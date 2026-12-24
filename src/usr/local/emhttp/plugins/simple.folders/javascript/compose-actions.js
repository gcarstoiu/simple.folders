/* simple.folders - what the Compose tab's commands do.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Compose Manager runs every stack command; this page starts it and
 * follows it in the Docker tab's progress panel, one line per container
 * with the phase Compose reports, and Compose's own output under Show log.
 *
 *   Compose Manager Plus   its ComposeUtil.php, as its own page does with
 *                          "run in background" off: the command runs on
 *                          its own and its output is read back from Plus
 *                          (Exec.php getTerminalOutput). The background
 *                          mode would also post an Unraid notification
 *                          after every command.
 *   the original           has nothing to follow, so include/Compose.php
 *                          runs its compose.sh with the arguments its page
 *                          would use, and this reads the output from there.
 *
 *   Up        up -d: creates what is missing, starts what is stopped
 *   Stop      stop: nothing is removed
 *   Restart   stop, then up
 *   Update    Compose Manager's update: pull, then bring up what changed
 *   Down      down: containers and networks removed; files and named
 *             volumes stay
 *
 * One job at a time across both tabs (jobs.js).
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var C = SF.compose = SF.compose || {};
  var A = C.actions = {};

  var TITLES = { up: 'Starting', stop: 'Stopping', restart: 'Restarting', update: 'Updating', down: 'Taking down' };
  var BUSY = { up: 'Starting…', stop: 'Stopping…', restart: 'Restarting…', update: 'Updating…', down: 'Taking down…' };
  var DONE = { up: 'started', stop: 'stopped', restart: 'restarted', update: 'updated', down: 'taken down' };

  /* What each runs, in turn. */
  var PARTS = { up: ['up'], stop: ['stop'], restart: ['stop', 'up'], update: ['update'], down: ['down'] };
  var PLUS_ACTION = { up: 'composeUp', stop: 'composeStop', update: 'composeUpPullBuild', down: 'composeDown' };

  var PULL = 'Pull images';
  var POLL_MS = 1000;

  function S() { return C.store; }
  function plus() { return S().plus(); }

  /* The original reads most fields through urldecode() a second time, after
   * PHP's own decoding; encoding them once more first makes that a no-op.
   * Not scriptContents, which it does not. Plus decodes once. */
  function q(value) { return plus() ? value : encodeURIComponent(value); }

  function exec(params) {
    return SF.api.composeManager(plus() ? 'include/Exec.php' : 'php/exec.php', params);
  }

  /* Compose Manager answers in JSON or in a plain line; either way, an
   * error is said in its own words. */
  function json(text) {
    var data = null;
    try { data = JSON.parse(text); } catch (e) { /* a plain line */ }
    if (/arrayNotStarted\.sh\s*$/.test(String(text).trim())) throw new Error('The array is not started');
    if (data && (data.error || data.result === 'error')) {
      throw new Error(data.error === 'identity'
        ? 'Compose Manager Plus needs to know which project this stack runs as. Open it in Compose Manager and pick one.'
        : (data.message || data.error || 'Compose Manager refused'));
    }
    return data;
  }
  A.exec = exec;
  A.json = json;
  A.q = q;

  /* ---------------------------------------------------------------------
   * Starting a command and following it
   *
   * start(stack, part) -> Promise of a follower: next() -> Promise of
   * { text, done, exitCode }, where text is everything it printed so far.
   * ------------------------------------------------------------------- */
  function start(stack, part) {
    return plus() ? startPlus(stack, part) : startOriginal(stack, part);
  }

  function startPlus(stack, part) {
    return SF.api.composeManager('include/ComposeUtil.php', {
      action: PLUS_ACTION[part], path: stack.path, profile: '', background: 0, trackOperation: 1
    }).then(function (text) {
      var data = json(text);
      if (!data) throw new Error('Compose Manager Plus did not start the command');
      var url = String(data.url || '');
      var session = (url.match(/[?&]session=([^&]+)/) || [])[1] || '';
      var operation = data.operations ? data.operations[stack.key] : null;
      if (!session && !operation) throw new Error(data.message || 'Compose Manager Plus did not start the command');
      return session ? followSession(session) : followReceipt(stack, operation);
    });
  }

  /* Plus's terminal session: its output and, once it ends, its exit code. */
  function followSession(session) {
    var text = '', offset = 0, generation = 0;
    return {
      next: function () {
        return exec({ action: 'getTerminalOutput', session: session, offset: offset, generation: generation })
          .then(function (raw) {
            var data = json(raw) || {};
            var out = data.output || {};
            if (out.reset) text = '';
            text += decode(out.data || '');
            offset = out.offset || 0;
            generation = out.generation || 0;
            var st = data.session || {};
            var done = st.state === 'completed' && !out.remaining;
            return { text: text, done: done, exitCode: done ? (st.exitCode === undefined ? 1 : Number(st.exitCode)) : null };
          });
      }
    };
  }

  /* When Plus ran it in the background after all (no terminal), only its
   * receipt and its last_cmd.log can be read. */
  function followReceipt(stack, operation) {
    return {
      next: function () {
        return exec({ action: 'getUiOperation', script: stack.key, operationId: operation })
          .then(function (raw) {
            var op = (json(raw) || {}).operation || {};
            return exec({ action: 'getLastCmdLog', script: stack.key }).then(function (rawLog) {
              var log = (json(rawLog) || {}).log || '';
              var done = op.state === 'completed';
              return { text: log, done: done, exitCode: done ? Number(op.exitCode || 0) : null };
            });
          });
      }
    };
  }

  function startOriginal(stack, part) {
    return SF.api.stackRun(stack.key, part).then(function (res) {
      return {
        next: function () {
          return SF.api.stackJob(res.job).then(function (job) {
            return { text: job.output || '', done: job.state === 'done', exitCode: job.exitCode };
          });
        }
      };
    });
  }

  /* base64 of bytes that are UTF-8. */
  function decode(b64) {
    if (!b64) return '';
    try {
      var bin = root.atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (e) { return ''; }
  }

  /* ---------------------------------------------------------------------
   * What a terminal shows
   *
   * Plus runs the command on a terminal, so Compose draws its progress
   * there: lines rewritten in place with cursor moves, colours, a spinner.
   * This plays those moves onto a page of lines and returns what is left
   * on it, which is what the person at the terminal would read. Plain
   * output (the original's) passes through unchanged.
   * ------------------------------------------------------------------- */
  C.screen = function (raw) {
    var lines = [''], row = 0, col = 0;
    var s = String(raw);
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '\x1b') {
        var m = /^\x1b\[([?0-9;]*)([A-Za-z])/.exec(s.slice(i, i + 24));
        if (!m) { var o = /^\x1b[\]P].*?(\x07|\x1b\\)/.exec(s.slice(i, i + 256)); i += o ? o[0].length - 1 : 0; continue; }
        var n = parseInt(m[1], 10) || 1;
        if (m[2] === 'A') { row = Math.max(0, row - n); col = 0; }
        else if (m[2] === 'B') { row += n; while (lines.length <= row) lines.push(''); }
        else if (m[2] === 'G') { col = Math.max(0, n - 1); }
        else if (m[2] === 'K') { lines[row] = m[1] === '2' ? '' : lines[row].slice(0, col); if (m[1] === '2') col = 0; }
        else if (m[2] === 'J') { lines.length = row + 1; lines[row] = lines[row].slice(0, col); }
        i += m[0].length - 1;
        continue;
      }
      if (ch === '\r') { col = 0; continue; }
      if (ch === '\n') { row++; col = 0; while (lines.length <= row) lines.push(''); continue; }
      if (ch < ' ' && ch !== '\t') continue;
      var line = lines[row];
      while (line.length < col) line += ' ';
      lines[row] = line.slice(0, col) + ch + line.slice(col + 1);
      col++;
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.map(function (l) { return l.replace(/\s+$/, ''); }).join('\n');
  };

  /* ---------------------------------------------------------------------
   * Reading Compose's lines
   *
   *   Container paperless-db-1  Started
   *   ✔ Container paperless-db-1  Recreated
   *   webserver Pulled
   * ------------------------------------------------------------------- */
  var PHASES = {
    starting: ['active', 'starting'], started: ['done', 'started'],
    stopping: ['active', 'stopping'], stopped: ['done', 'stopped'],
    recreate: ['active', 'recreating'], recreated: ['done', 'updated'],
    create: ['active', 'creating'], creating: ['active', 'creating'], created: ['active', 'created'],
    running: ['done', 'up to date'],
    removing: ['active', 'removing'], removed: ['done', 'removed'],
    waiting: ['active', 'waiting'], healthy: ['done', 'healthy'],
    killing: ['active', 'killing'], killed: ['done', 'killed'],
    restarting: ['active', 'restarting'], restarted: ['done', 'restarted'],
    error: ['failed', 'error']
  };

  /* -> { containers: { name: [state, note] }, pulled, pulling } */
  C.readProgress = function (text, cmd) {
    var out = { containers: {}, pulled: 0, pulling: 0 };
    var pulls = {};
    String(text).split('\n').forEach(function (line) {
      var clean = line.replace(/^[\s✔✘✓✗⠀-⣿!-]+/, '').trim();
      var m = /^Container\s+(\S+)\s+([A-Za-z]+)/.exec(clean);
      if (m) {
        var phase = PHASES[m[2].toLowerCase()];
        if (phase) {
          var note = phase[1];
          if (cmd === 'up' && note === 'up to date') note = 'running';
          if (cmd !== 'update' && note === 'updated') note = 'recreated';
          if (cmd === 'restart' && note === 'started') note = 'restarted';
          out.containers[m[1]] = [phase[0], note];
        }
        return;
      }
      var p = /^(\S+)\s+(Pulling|Pulled|Skipped|Error)\b/.exec(clean);
      if (p && !/^(Network|Volume|Image)$/.test(p[1])) pulls[p[1]] = p[2];
    });
    Object.keys(pulls).forEach(function (svc) {
      if (pulls[svc] === 'Pulling') out.pulling++;
      else out.pulled++;
    });
    return out;
  };

  /* ---------------------------------------------------------------------
   * A command on one stack, or on several in turn
   * ------------------------------------------------------------------- */
  A.run = function (stack, cmd) { return runStacks([stack], cmd, TITLES[cmd] + ' ' + stack.name); };

  function runStacks(stacks, cmd, title) {
    if (!stacks.length) return Promise.resolve(false);
    var one = stacks.length === 1;
    var members = one ? S().members(stacks[0]) : [];
    var rows = one ? (cmd === 'update' ? [PULL] : []).concat(members.map(function (ct) { return ct.name; }))
                   : stacks.map(function (s) { return s.name; });
    if (one && !members.length && cmd !== 'update') rows = [stacks[0].name];
    var job = SF.jobs.begin(title, rows, { log: true });
    if (!job) return Promise.resolve(false);

    var log = '';
    var failures = 0, failedRun = false;
    var steps = 0;
    var totalSteps = stacks.length;

    function runOne(stack) {
      var parts = PARTS[cmd];
      S().setBusy('stack:' + stack.key, BUSY[cmd]);
      if (!one) job.mark(stack.name, 'active', BUSY[cmd].replace('…', '').toLowerCase());
      var before = log ? log + '\n\n' : '';
      var shown = '';

      function part(i) {
        if (i >= parts.length) return Promise.resolve(0);
        return start(stack, parts[i]).then(function (follower) {
          var prefix = shown ? shown + '\n' : '';
          return follow(follower, function (text) {
            shown = prefix + text;
            log = before + (one ? '' : '== ' + stack.name + ' ==\n') + shown;
            job.log(log);
            if (one) mark(text, parts[i]);
          }).then(function (code) {
            return code === 0 ? part(i + 1) : code;
          });
        });
      }

      function mark(text, partCmd) {
        var p = C.readProgress(text, cmd === 'restart' && partCmd === 'stop' ? 'stop-of-restart' : cmd);
        var done = 0;
        if (cmd === 'update') {
          var pulled = p.pulled && !p.pulling;
          job.mark(PULL, pulled ? 'done' : 'active',
                   p.pulled || p.pulling ? p.pulled + ' pulled' + (p.pulling ? ', ' + p.pulling + ' pulling' : '') : 'pulling');
          if (pulled) done++;
        }
        Object.keys(p.containers).forEach(function (name) {
          var st = p.containers[name];
          /* Restart's stop half ends a container's line at "stopped"; the
           * up half finishes it. */
          if (cmd === 'restart' && partCmd === 'stop' && st[0] === 'done') st = ['active', 'stopped'];
          job.mark(name, st[0], st[1]);
          if (st[0] === 'done' || st[0] === 'failed') done++;
        });
        job.step(Math.min(done, rows.length), rows.length);
      }

      return part(0).catch(function (err) {
        log += (log ? '\n' : '') + (err.message || String(err));
        job.log(log);
        SF.jobs.toast(stack.name + ': ' + (err.message || 'failed'), 'error');
        return -1;
      }).then(function (code) {
        S().setBusy('stack:' + stack.key, null);
        steps++;
        if (code !== 0) {
          failures++;
          failedRun = true;
          if (!one) job.mark(stack.name, 'failed', code === -1 ? 'failed' : 'exit ' + code);
        } else if (!one) {
          job.mark(stack.name, 'done', DONE[cmd]);
        }
        if (!one) job.step(steps, totalSteps);
        return code;
      });
    }

    var chain = Promise.resolve();
    stacks.forEach(function (stack) { chain = chain.then(function () { return runOne(stack); }); });

    return chain.then(function () {
      return C.refresh();
    }).then(function () {
      var bad = one ? settle(job, stacks[0], cmd, members, failures) : 0;
      if (!failures && bad) failures = 1;
      var summary = bad && one && !failedRun
        ? stacks[0].name + ': ' + U.plural(bad, 'container') + ' not ' + (cmd === 'stop' ? 'stopped' : cmd === 'down' ? 'removed' : 'running')
        : failures
        ? (one ? stacks[0].name + ': ' + TITLES[cmd].toLowerCase() + ' failed' : failures + ' of ' + stacks.length + ' failed')
        : (one ? stacks[0].name + ' ' + DONE[cmd] : U.plural(stacks.length, 'stack') + ' ' + DONE[cmd]);
      job.finish(summary, failures);
      return failures === 0;
    });
  }

  /* Until the command ends: its output after every poll. -> exit code */
  function follow(follower, onText) {
    return new Promise(function (resolve, reject) {
      function tick() {
        follower.next().then(function (r) {
          onText(C.screen(r.text));
          if (r.done) { resolve(r.exitCode === null || r.exitCode === undefined ? 0 : r.exitCode); return; }
          setTimeout(tick, POLL_MS);
        }).catch(reject);
      }
      tick();
    });
  }

  /* Once it has ended, each line says where its container is now, as
   * Docker reports it. One that is not where the command should have left
   * it - exited after an Up, still up after a Stop - is marked failed, and
   * keeps the panel open. -> how many those are */
  function settle(job, stack, cmd, members, failed) {
    var after = S().stack(stack.key);
    var byName = {};
    (after ? S().members(after) : []).forEach(function (ct) { byName[ct.name] = ct; });
    var recreated = 0, bad = 0;

    members.forEach(function (ct) {
      var now = byName[ct.name];
      var state = now ? now.state : 'gone';
      /* An update leaves a stopped container stopped. */
      var want = cmd === 'stop' ? 'stopped' : cmd === 'down' ? 'gone'
        : cmd === 'update' && ct.state !== 'running' ? state : 'running';
      if (state !== want) {
        bad++;
        job.mark(ct.name, 'failed', state === 'gone' ? 'removed' : now && S().failed(now) ? 'exited, code ' + now.exitCode : state);
        return;
      }
      var note = cmd === 'down' ? 'removed' : cmd === 'stop' ? 'stopped'
        : cmd === 'update' ? (now.id !== ct.id ? 'updated' : (state === 'running' ? 'up to date' : 'stopped'))
        : cmd === 'restart' ? 'restarted' : 'running';
      if (cmd === 'update' && now.id !== ct.id) recreated++;
      job.mark(ct.name, 'done', note);
    });

    if (cmd === 'update') job.mark(PULL, failed ? 'failed' : 'done', failed ? 'failed' : recreated ? recreated + ' new' : 'up to date');
    if (!members.length) job.mark(stack.name, failed ? 'failed' : 'done', failed ? 'failed' : DONE[cmd]);
    var total = members.length + (cmd === 'update' ? 1 : 0) || 1;
    job.step(total, total);
    return bad;
  }

  /* ---------------------------------------------------------------------
   * Every stack: the foot of the table
   * ------------------------------------------------------------------- */
  A.all = function (cmd) {
    var stacks = S().state.stacks.filter(function (stack) {
      var sum = S().summary(stack);
      return cmd === 'up' ? sum.total === 0 || sum.running < sum.total : sum.running + sum.paused > 0;
    });
    if (!stacks.length) { SF.jobs.toast('Nothing to do'); return; }
    /* Stop goes last to first, as the start order runs the other way. */
    if (cmd === 'stop') stacks = stacks.slice().reverse();
    if (cmd === 'stop') {
      SF.dialog.confirm({
        title: 'Stop every stack?',
        body: 'Every running stack is stopped, last to first. Nothing is removed; Start all brings them back.',
        list: stacks.map(function (s) { return { text: s.name, note: S().summary(s).running + ' running' }; }),
        confirmText: 'Stop all (' + stacks.length + ')',
        tone: 'danger',
        onConfirm: function () { runStacks(stacks, 'stop', 'Stopping every stack'); }
      });
      return;
    }
    runStacks(stacks, 'up', 'Starting every stack');
  };

  A.updateAll = function () {
    var stacks = S().state.stacks.filter(function (s) {
      return plus() ? S().summary(s).updates > 0 : S().summary(s).total > 0;
    });
    if (!stacks.length) { SF.jobs.toast(plus() ? 'Every stack is up to date' : 'Nothing to update'); return; }
    SF.dialog.confirm({
      title: 'Update ' + U.plural(stacks.length, 'stack') + '?',
      body: 'Each stack pulls its images, then brings up what changed, one stack at a time.',
      list: stacks.map(function (s) {
        var n = S().summary(s).updates;
        return { text: s.name, note: plus() ? U.plural(n, 'update') : 'pull, then up', tone: n ? 'warn' : null };
      }),
      confirmText: 'Update',
      tone: 'warn',
      onConfirm: function () { runStacks(stacks, 'update', 'Updating ' + U.plural(stacks.length, 'stack')); }
    });
  };

  /* Plus's own check, one stack or all of them. */
  A.checkUpdates = function (stack) {
    var label = stack ? stack.name : 'every stack';
    SF.jobs.run('Checking for updates', [label], [{
      name: label, note: 'checking', doneNote: 'checked', busyLabel: 'Checking…',
      run: function () {
        return exec(stack ? { action: 'checkStackUpdates', script: stack.key } : { action: 'checkAllStacksUpdates' })
          .then(json);
      }
    }], { store: S(), refresh: C.refresh, unit: 'stack' });
  };

  /* ---------------------------------------------------------------------
   * One container, or a stack Compose Manager does not hold: Docker's own
   * start, stop and restart, as on the Docker tab
   * ------------------------------------------------------------------- */
  var ONE = {
    start:   ['Starting', 'Starting…', 'starting', 'started'],
    stop:    ['Stopping', 'Stopping…', 'stopping', 'stopped'],
    restart: ['Restarting', 'Restarting…', 'restarting', 'restarted'],
    pause:   ['Pausing', 'Pausing…', 'pausing', 'paused'],
    resume:  ['Resuming', 'Resuming…', 'resuming', 'resumed']
  };

  function containerStep(ct, action) {
    var t = ONE[action];
    return { name: ct.name, note: t[2], doneNote: t[3], busyLabel: t[1],
             run: function () { return SF.api.container(action, ct.id); } };
  }

  A.one = function (ct, action) {
    SF.jobs.run(ONE[action][0] + ' ' + ct.name, [ct.name], [containerStep(ct, action)],
                { store: S(), refresh: C.refresh });
  };

  A.outside = function (stack, action) {
    var members = S().members(stack);
    var targets = members.filter(function (ct) {
      return action === 'start' ? ct.state === 'stopped'
        : action === 'stop' ? ct.state !== 'stopped' : ct.state === 'running';
    });
    if (action === 'stop') targets = targets.slice().reverse();
    if (!targets.length) { SF.jobs.toast('Nothing to do in “' + stack.name + '”'); return; }
    SF.jobs.run(ONE[action][0] + ' ' + stack.name, targets.map(function (ct) { return ct.name; }),
                targets.map(function (ct) { return containerStep(ct, action); }),
                { store: S(), refresh: C.refresh });
  };

  /* ---------------------------------------------------------------------
   * Logs: Compose Manager's own viewer, in a window of its own
   * ------------------------------------------------------------------- */
  A.logs = function (stack) {
    if (!stack.managed) {
      var cts = S().members(stack);
      if (cts.length === 1 && typeof root.openTerminal === 'function') root.openTerminal('docker', cts[0].name, '.log');
      else SF.jobs.toast('Each container’s log is in its own menu');
      return;
    }
    var width = Math.min(root.screen.availWidth, 1200), height = Math.min(root.screen.availHeight, 800);
    SF.api.composeManager(plus() ? 'include/ComposeUtil.php' : 'php/compose_util.php',
                          { action: 'composeLogs', path: q(stack.path), profile: '' })
      .then(function (text) {
        var url = String(text).trim();
        if (/arrayNotStarted/.test(url)) throw new Error('The array is not started');
        if (/^\/plugins\//.test(url)) {
          root.open(url, 'Logs_' + stack.key, 'height=' + height + ',width=' + width + ',resizable=yes,scrollbars=yes');
          return;
        }
        /* The original set to "basic" output answers with the command
         * itself, which its own page hands to Unraid's openBox. */
        if (url && typeof root.openBox === 'function') { root.openBox(url, 'Logs: ' + stack.name, height, width, true); return; }
        throw new Error('Compose Manager has no logs to show');
      })
      .catch(function (err) { SF.jobs.toast(err.message, 'error'); });
  };

  /* ---------------------------------------------------------------------
   * Down asks first: it removes the containers
   * ------------------------------------------------------------------- */
  A.confirmDown = function (stack) {
    var members = S().members(stack);
    SF.dialog.confirm({
      title: 'Take “' + stack.name + '” down?',
      body: 'Its containers are stopped and removed, with the networks Compose made for it. '
          + 'Its files, named volumes and folders stay; Up creates it again.',
      list: members.map(function (ct) { return { text: ct.name, note: S().status(ct).label.toLowerCase() }; }),
      confirmText: 'Down',
      tone: 'warn',
      onConfirm: function () { A.run(stack, 'down'); }
    });
  };

  /* ---------------------------------------------------------------------
   * Autostart and start order
   * ------------------------------------------------------------------- */
  A.setAutostart = function (stack, on) {
    exec({ action: 'updateAutostart', script: q(stack.key), autostart: on ? 'true' : 'false' })
      .then(json)
      .then(C.refresh)
      .catch(function (err) { SF.jobs.toast(err.message, 'error'); });
  };

  /* Plus starts stacks in its own order (stack-order.json); with the
   * original the order is this list's only. */
  A.reorder = function (keys) {
    var save = plus()
      ? exec({ action: 'saveStackOrder', projects: keys }).then(json)
      : SF.api.stackOrder(keys);
    return save.then(C.refresh).catch(function (err) { SF.jobs.toast(err.message, 'error'); return C.refresh(); });
  };

  A.move = function (stack, delta) {
    var keys = S().state.stacks.map(function (s) { return s.key; });
    var from = keys.indexOf(stack.key), to = from + delta;
    if (from < 0 || to < 0 || to >= keys.length) return;
    keys.splice(from, 1);
    keys.splice(to, 0, stack.key);
    A.reorder(keys);
  };

  /* ---------------------------------------------------------------------
   * Schedules
   * ------------------------------------------------------------------- */
  C.schedule = function (stack) {
    var store = S();
    var members = store.members(stack);
    SF.schedule.openGroup({
      title: stack.name,
      lead: U.el('span.sf-sch-ftile', { 'data-color': stack.color || 'slate', 'aria-hidden': 'true' }, [C.render.stackIcon(stack)]),
      sub: 'Stack · ' + U.plural(members.length, 'container'),
      schedule: store.stackSchedule(stack.key),
      members: members,
      desc: {
        restart: 'Every running container in the stack',
        off: 'Stops the stack, then starts it again; nothing is removed',
        update: 'Pulls new images, then brings up what changed'
      },
      updateNote: plusClash(stack),
      head: function (n, total) {
        return !total ? 'No containers in it yet' : n + ' of ' + U.plural(total, 'container') + ' follow the stack';
      },
      line: function (follows, any, own, ownText) {
        return follows
          ? 'Follows the stack' + (own ? ' · own schedule set aside' : '')
          : (own ? 'Own: ' + ownText : 'No schedule of its own');
      },
      switchLabel: function (ct) { return 'Follow the stack: ' + ct.name; },
      own: function (ct) { return store.schedule(ct.name); },
      save: function (schedule) { return SF.api.saveStackSchedule(stack.key, schedule); },
      onSaved: function (data) {
        store.setSchedules(data.schedules, data.stackSchedules);
        if (SF.store.state.loaded) SF.store.setSchedules(data.schedules, data.folderSchedules);
      }
    });
  };

  C.scheduleContainer = function (ct) {
    SF.schedule.open(ct, { store: S(), follows: S().followedStack(ct.name) });
  };

  /* Plus's own auto-update for the same stack: said where ours is set, with
   * a way to switch Plus's off. Its settings file keeps only the stacks it
   * is sent, so the whole file goes back with this one changed. */
  var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  function plusClash(stack) {
    var p = stack.plusUpdate;
    if (!plus() || !p) return null;
    var when = p.schedule === 'weekly' ? 'every ' + (WEEKDAYS[p.weekday] || 'week')
      : p.schedule === 'monthly' ? 'on day ' + p.monthday + ' of every month'
      : 'every day';
    var text = U.el('p', { text: 'Compose Manager Plus also updates this stack, ' + when + (p.time ? ' at ' + p.time : '') + '. With both on, it may update twice.' });
    var button = U.el('button.sf-btn.sf-cm-clash-btn', {
      type: 'button',
      onClick: function () {
        button.disabled = true;
        SF.api.composeManager('include/AutoUpdate.php', { action: 'getConfig' })
          .then(function (raw) {
            var config = JSON.parse(raw || '{}');
            if (!config || typeof config !== 'object' || Array.isArray(config)) config = {};
            if (!config[p.source]) throw new Error('Plus no longer updates this stack');
            config[p.source].enabled = false;
            return SF.api.composeManager('include/AutoUpdate.php', { action: 'saveConfig', data: JSON.stringify(config) });
          })
          .then(function (raw) {
            var res = JSON.parse(raw || '{}');
            if (!res.ok) throw new Error(res.error || 'Compose Manager Plus did not save it');
            U.clear(box).appendChild(U.el('p', { text: 'Compose Manager Plus no longer updates this stack.' }));
            C.refresh();
          })
          .catch(function (err) { button.disabled = false; SF.jobs.toast(err.message, 'error'); });
      }
    }, 'Switch Plus’s update off');
    var box = U.el('div.sf-cm-clash', { role: 'note' }, [text, button]);
    return box;
  }
})(window);
