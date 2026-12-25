/* simple.folders - the job engine, progress panel and toasts.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * DESIGN_SPEC.md 7: every bulk operation runs SEQUENTIALLY, one container at
 * a time, and only ONE job runs at a time across the whole page. A second
 * request is refused with a toast rather than queued - two jobs interleaving
 * start order would make the ordering guarantee meaningless.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var J = SF.jobs = {};

  var current = null;          // the running job, or null
  var panel = null;            // { node, fill, step, rows }
  var dismissTimer = null;

  var TOAST_MS = 4200;
  var PANEL_MS = 6500;

  J.running = function () { return current !== null; };
  J.title = function () { return current ? current.title : null; };

  /* ---------------------------------------------------------------------
   * Toasts (spec 7.2)
   * ------------------------------------------------------------------- */
  J.toast = function (message, tone) {
    var host = U.layer().querySelector('.sf-toasts');
    if (!host) {
      host = U.el('div.sf-toasts', { 'aria-live': 'polite' });
      U.layer().appendChild(host);
    }

    var node = U.el('div.sf-toast' + (tone ? '.sf-toast-' + tone : ''), { text: message });
    host.appendChild(node);
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, TOAST_MS);
  };

  /* ---------------------------------------------------------------------
   * Running a job
   *
   * A job is a title plus a list of steps. Each step is either a container
   * action or a wait; waits count as steps in the progress total, which is
   * what makes the "starts 5 s apart" delay visible rather than looking like
   * a hang (spec 7.1).
   *
   * step = { name, note, run() }  |  { wait: seconds }
   *
   * opts.store and opts.refresh are the view the job acts for: the Docker
   * tab's (the default) or the Compose tab's. opts.unit names what the
   * targets are in the summary ("3 stacks started").
   * ------------------------------------------------------------------- */
  J.run = function (title, targets, steps, opts) {
    opts = opts || {};
    var store = opts.store || SF.store;
    var refresh = opts.refresh || SF.refresh;
    if (current) {
      J.toast('Another job is still running');
      return Promise.resolve(false);
    }
    if (!steps.length) return Promise.resolve(false);

    current = { title: title, cancelled: false };
    openPanel(title, targets);

    var index = 0;
    var failures = 0;

    function next() {
      if (index >= steps.length) return Promise.resolve();

      var step = steps[index++];
      setProgress(index, steps.length);

      if (step.wait) {
        markRow(step.name, 'active', 'wait ' + step.wait + ' s');
        return U.sleep(step.wait * 1000).then(next);
      }

      markRow(step.name, 'active', step.note || 'working');
      store.setBusy(step.name, step.busyLabel || 'Working…');

      return step.run()
        .then(function () {
          markRow(step.name, 'done', step.doneNote || 'done');
        })
        .catch(function (err) {
          failures++;
          markRow(step.name, 'failed', 'failed');
          J.toast(step.name + ': ' + (err.message || 'failed'), 'error');
        })
        .then(function () {
          store.setBusy(step.name, null);
          return next();
        });
    }

    return next().then(function () {
      current = null;
      store.clearBusy();
      return refresh().then(function () {
        finishPanel(summaryText(title, targets.length, failures, opts.unit), failures);
        return failures === 0;
      });
    });
  };

  function summaryText(title, count, failures, unit) {
    if (failures) return failures + ' of ' + count + ' failed';
    return U.plural(count, unit || 'container') + ' ' + pastTense(title);
  }

  /* ---------------------------------------------------------------------
   * A job driven from outside: a Compose command, which Compose Manager
   * runs and this page follows (compose.js). Same rule - one job at a time
   * - and the same panel, with the command's own output under "Show log".
   *
   *   J.begin(title, rows, { log: true })  ->  handle, or null while busy
   *   handle.mark(row, 'queued'|'active'|'done'|'failed', note)
   *   handle.step(done, total)
   *   handle.log(text)          the whole output so far
   *   handle.finish(summary, failures)
   * ------------------------------------------------------------------- */
  J.begin = function (title, rows, opts) {
    if (current) { J.toast('Another job is still running'); return null; }
    opts = opts || {};
    current = { title: title };
    openPanel(title, rows, opts.log);
    var done = false;
    return {
      mark: function (row, state, note) { if (!done) { ensureRow(row); markRow(row, state, note); } },
      step: function (n, total) { if (!done) setProgress(n, total); },
      log: function (text) { if (!done) setLog(text); },
      finish: function (summary, failures) {
        if (done) return;
        done = true;
        current = null;
        finishPanel(summary, failures);
      }
    };
  };

  function pastTense(title) {
    var verb = title.split(' ')[0].toLowerCase();
    return ({
      starting: 'started', stopping: 'stopped', restarting: 'restarted',
      pausing: 'paused', resuming: 'resumed', updating: 'updated',
      checking: 'checked'
    })[verb] || 'done';
  }

  /* ---------------------------------------------------------------------
   * Progress panel (spec 7.1)
   * ------------------------------------------------------------------- */
  function openPanel(title, targets, withLog) {
    closePanel();
    clearTimeout(dismissTimer);

    var fill = U.el('div.sf-progress-fill');
    var step = U.el('span.sf-panel-step', { text: 'Step 0 of —' });
    var list = U.el('ul.sf-panel-list');

    /* The command's own output, for when the lines above are not enough.
     * Open from the start: it is what people used to watch. */
    var log = null, logBox = null, logToggle = null;
    if (withLog) {
      logBox = U.el('pre.sf-panel-log', { tabindex: '0', 'aria-label': 'Command output' });
      logToggle = U.el('button.sf-panel-logbtn', {
        type: 'button',
        'aria-expanded': 'true',
        onClick: function () {
          var open = logBox.hidden;
          logBox.hidden = !open;
          logToggle.setAttribute('aria-expanded', String(open));
          logToggle.textContent = open ? 'Hide log' : 'Show log';
        }
      }, 'Hide log');
      log = U.el('div.sf-panel-logwrap', null, [logToggle, logBox]);
    }

    var node = U.el('div.sf-panel', { role: 'status', 'aria-live': 'polite' }, [
      U.el('div.sf-panel-head', null, [U.el('span.sf-panel-title', { text: title }), step]),
      U.el('div.sf-progress', null, [fill]),
      list,
      log
    ]);

    U.layer().appendChild(node);
    panel = { node: node, fill: fill, step: step, list: list, rows: {}, logBox: logBox };
    targets.forEach(ensureRow);
  }

  function ensureRow(name) {
    if (!panel || panel.rows[name]) return;
    var mark = U.el('span.sf-mark.sf-mark-queued', { 'aria-hidden': 'true' });
    var note = U.el('span.sf-panel-note', { text: 'queued' });
    var row = U.el('li.sf-panel-row', null, [
      mark, U.el('span.sf-panel-name', { text: name }), note
    ]);
    panel.rows[name] = { row: row, mark: mark, note: note };
    panel.list.appendChild(row);
  }

  /* Follows the end of the output unless the reader has scrolled up. */
  function setLog(text) {
    if (!panel || !panel.logBox) return;
    var box = panel.logBox;
    var atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
    if (box.textContent !== text) box.textContent = text;
    if (atEnd) box.scrollTop = box.scrollHeight;
  }

  function setProgress(done, total) {
    if (!panel) return;
    panel.step.textContent = 'Step ' + done + ' of ' + total;
    panel.fill.style.width = Math.round((done / total) * 100) + '%';
  }

  function markRow(name, state, note) {
    if (!panel || !panel.rows[name]) return;
    var row = panel.rows[name];
    row.mark.className = 'sf-mark sf-mark-' + state;
    row.note.textContent = note;
    row.row.classList.toggle('is-active', state === 'active');
    row.row.classList.toggle('is-failed', state === 'failed');
  }

  function finishPanel(summary, failures) {
    if (!panel) return;
    setProgress(1, 1);

    var foot = U.el('div.sf-panel-foot', null, [
      U.el('span', null, [
        U.el('span.sf-mark.' + (failures ? 'sf-mark-failed' : 'sf-mark-done'), { 'aria-hidden': 'true' }),
        ' ' + summary
      ]),
      U.el('button.sf-panel-close', { type: 'button', onClick: closePanel }, 'Close')
    ]);
    /* Above the log, so Close is not pushed out of sight. */
    var logWrap = panel.node.querySelector('.sf-panel-logwrap');
    panel.node.insertBefore(foot, logWrap);

    /* A job that failed stays up until it is read; a clean one gets out of
     * the way on its own (spec 7.1). */
    if (!failures) dismissTimer = setTimeout(closePanel, PANEL_MS);
  }

  function closePanel() {
    clearTimeout(dismissTimer);
    if (panel && panel.node.parentNode) panel.node.parentNode.removeChild(panel.node);
    panel = null;
  }

  J.closePanel = closePanel;

  /* ---------------------------------------------------------------------
   * The update job (spec 7)
   *
   * "Update" and "force update" are the same operation on different target
   * sets: Unraid's scripts/update_container always pulls and recreates, and
   * restores the container's previous running state. Our Update.php runs it
   * in the background and reports phases; we poll rather than parse the
   * nchan log, whose text is translated on non-English servers.
   * ------------------------------------------------------------------- */
  J.update = function (title, containers) {
    if (current) { J.toast('Another job is still running'); return Promise.resolve(false); }
    if (!containers.length) return Promise.resolve(false);

    var names = containers.map(function (ct) { return ct.name; });
    current = { title: title };
    openPanel(title, names);
    names.forEach(function (n) { SF.store.setBusy(n, 'Updating…'); });

    return SF.api.startUpdate(names)
      .then(function (res) { return poll(res.job, names); })
      .catch(function (err) {
        J.toast(err.message || 'Update failed to start', 'error');
      })
      .then(function () {
        current = null;
        SF.store.clearBusy();
        return SF.refresh();
      });
  };

  function poll(job, names) {
    return new Promise(function (resolve) {
      var seen = {};

      function tick() {
        SF.api.updateState(job).then(function (state) {
          (state.containers || []).forEach(function (entry) {
            var mark = entry.status === 'done' ? 'done'
                     : entry.status === 'failed' ? 'failed'
                     : entry.status === 'active' ? 'active' : 'queued';
            markRow(entry.name, mark, entry.note || entry.status);
            if (mark === 'done' || mark === 'failed') seen[entry.name] = true;
          });

          setProgress(Object.keys(seen).length, names.length);

          if (state.finished) {
            var failures = (state.containers || []).filter(function (e) { return e.status === 'failed'; }).length;
            finishPanel(summaryText('Updating', names.length, failures), failures);
            resolve();
            return;
          }
          setTimeout(tick, 1000);
        }).catch(function (err) {
          J.toast(err.message || 'Lost track of the update', 'error');
          finishPanel('Update status unavailable', 1);
          resolve();
        });
      }

      tick();
    });
  }
})(window);
