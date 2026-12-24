/* simple.folders - schedules: restart, off hours, auto-update, for one
 * container or a whole folder.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * A container's opens from "Schedule…" in its popover, which the row icon,
 * its ⋮ and a folded folder's icon strip all open; a folder's from
 * "Schedule…" in the folder popover. Three parts, each behind its own
 * switch:
 *
 *   Restart      the days picked, at one time
 *   Off hours    stopped every day at one time, started again at another
 *   Auto-update  the days picked, at one time: checked, and updated when
 *                there is a new version
 *
 * A folder's runs for its members in its start order, and lists them, each
 * with a switch: on, it follows the folder and its own schedule is set
 * aside; off, its own runs instead.
 *
 * On a phone (or any touch screen) a time is a row that opens a wheel under
 * it, and the dialog is a sheet from the bottom of the screen; elsewhere it
 * is the browser's own time field.
 *
 * Saving only stores the schedule (include/Schedules.php); cron does the
 * rest at the times set (scripts/schedule.php).
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var SCH = SF.schedule = {};

  /* ISO weekdays, as stored: 1 = Monday. */
  var DAYS = [[1, 'Mo', 'Monday'], [2, 'Tu', 'Tuesday'], [3, 'We', 'Wednesday'], [4, 'Th', 'Thursday'],
              [5, 'Fr', 'Friday'], [6, 'Sa', 'Saturday'], [7, 'Su', 'Sunday']];

  /* What a part starts at when it is switched on for the first time. */
  var FRESH = { days: [7], time: '04:00', stop: '01:00', start: '07:00', udays: [1, 2, 3, 4, 5, 6, 7], utime: '03:00' };

  /* Where times are wheels. */
  var TOUCH = '(max-width: 560px), (pointer: coarse)';

  /* ---------------------------------------------------------------------
   * A container's schedule
   * ------------------------------------------------------------------- */
  /* The Compose tab passes its own store (compose-actions.js): there a
   * container follows its stack's schedule, not a folder's.
   *   opts.store    has schedule(name), status(ct), setSchedules()
   *   opts.follows  the stack whose schedule covers it, or null */
  SCH.open = function (ct, opts) {
    opts = opts || {};
    var S = opts.store || SF.store;
    var draft = draftOf(S.schedule(ct.name));
    var follows = opts.store ? opts.follows : SF.store.followedFolder(ct.name);
    var what = opts.store ? 'stack' : 'folder';
    var parts = partsOf(draft, {
      restart: 'On the days you pick',
      off: 'Stopped every day for a while',
      update: opts.store && ct.service ? 'Pulls its image, then brings it up when it changed' : 'On the days you pick, at one time'
    });

    var status = S.status(ct);
    openDialog({
      title: ct.name,
      lead: SF.render.containerTile(ct, 'sf-sch-tile'),
      sub: U.el('div.sf-sch-state', null, [
        U.el('span.sf-dot.sf-dot-' + status.kind, { 'aria-hidden': 'true' }),
        U.el('span', { text: status.label })
      ]),
      before: follows ? U.el('div.sf-sch-note', null, [
        U.glyph(what === 'stack' ? 'stack' : 'folder'),
        U.el('div.sf-sch-note-text', null, [
          U.el('span.sf-sch-note-title', { text: 'Follows the ' + follows.name + ' ' + what + '’s schedule' }),
          U.el('span', { text: 'What is set here is kept but does not run. To run it, switch this container off in the ' + what + '’s Schedule…' })
        ])
      ]) : null,
      parts: parts,
      draft: draft,
      save: function (schedule) {
        return SF.api.saveSchedule(ct.name, schedule);
      },
      onSaved: function (data) {
        /* Both tabs show it, when both are on the page. */
        var compose = SF.compose && SF.compose.store;
        if (compose && compose.state.loaded) compose.setSchedules(data.schedules, data.stackSchedules);
        if (SF.store.state.loaded) SF.store.setSchedules(data.schedules, data.folderSchedules);
      }
    });
  };

  /* ---------------------------------------------------------------------
   * A folder's schedule
   * ------------------------------------------------------------------- */
  SCH.openFolder = function (folder) {
    var S = SF.store;
    var tile = U.el('span.sf-sch-ftile', { 'data-color': folder.color || 'slate', 'aria-hidden': 'true' }, [SF.render.folderIcon(folder)]);
    var members = S.members(folder);
    openGroup({
      title: folder.name,
      lead: tile,
      sub: 'Folder · ' + U.plural(members.length, 'container'),
      schedule: S.folderSchedule(folder.id),
      members: members,
      desc: {
        restart: 'The whole folder, in its start order',
        off: folder.reverseStop ? 'Stopped last to first, started first to last' : 'Stopped and started first to last',
        update: 'Each container with a new version'
      },
      head: function (n, total) {
        return !total ? 'No containers in it yet'
          : n === total ? (total === 1 ? 'Its container follows it' : 'All ' + total + ' containers follow it')
          : !n ? (total === 1 ? 'Its container does not follow it' : 'None of its ' + total + ' containers follow it')
          : n + ' of ' + total + ' containers follow it';
      },
      line: function (follows, any, own, ownText) {
        return follows && any
          ? (own ? 'Folder schedule; its own is set aside' : 'Folder schedule')
          : (own ? 'Own schedule: ' + ownText : 'No schedule');
      },
      switchLabel: function (ct) { return ct.name + ' follows the folder'; },
      own: function (ct) { return S.schedule(ct.name); },
      save: function (schedule) { return SF.api.saveFolderSchedule(folder.id, schedule); },
      onSaved: function (data) { S.setSchedules(data.schedules, data.folderSchedules); }
    });
  };

  /* A group's schedule: a folder's, or a Compose stack's (compose.js). It
   * runs for the members in order, and lists them, each with a switch: on,
   * it follows the group and its own schedule is set aside; off, its own
   * runs instead.
   *
   *   o.title, o.lead, o.sub     the dialog's heading
   *   o.schedule                 the group's schedule, or null
   *   o.members                  containers, in order
   *   o.desc                     each part's line
   *   o.head(n, total)           the members' heading
   *   o.line(follows, any, own, ownText)   one member's line
   *   o.switchLabel(ct), o.own(ct)
   *   o.updateNote               shown under the auto-update's time
   *   o.save(schedule)           -> promise of the server's answer
   *   o.onSaved(answer)          puts it in the store */
  function openGroup(o) {
    var draft = draftOf(o.schedule);
    var skip = o.schedule ? (o.schedule.skip || []).slice() : [];
    var members = o.members;

    var parts = partsOf(draft, o.desc, refresh, o.updateNote);

    /* Who follows it. */
    var headTitle = U.el('span.sf-sch-mem-title');
    var headSub = U.el('span.sf-sch-mem-sub', { text: 'Switch one off to keep its own schedule instead' });
    var rows = members.map(function (ct, i) {
      var sub = U.el('span.sf-sch-mem-desc');
      var on = skip.indexOf(ct.name) === -1;
      var track = U.el('button.sf-switch', {
        type: 'button',
        'data-state': on ? 'on' : 'off',
        'aria-pressed': String(on),
        'aria-label': o.switchLabel(ct),
        onClick: function () {
          on = !on;
          track.dataset.state = on ? 'on' : 'off';
          track.setAttribute('aria-pressed', String(on));
          var at = skip.indexOf(ct.name);
          if (on && at !== -1) skip.splice(at, 1);
          if (!on && at === -1) skip.push(ct.name);
          refresh();
        }
      }, [U.el('span.sf-switch-knob', { 'aria-hidden': 'true' })]);
      return {
        ct: ct, sub: sub,
        node: U.el('div.sf-sch-mem-row', null, [
          U.el('span.sf-sch-mem-num', { text: String(i + 1), 'aria-hidden': 'true' }),
          SF.render.containerTile(ct, 'sf-sch-mem-tile'),
          U.el('div.sf-sch-mem-text', null, [U.el('span.sf-sch-mem-name', { text: ct.name }), sub]),
          track
        ])
      };
    });
    var list = U.el('div.sf-sch-mem', null, [
      U.el('div.sf-sch-mem-head', null, [headTitle, members.length ? headSub : null])
    ].concat(rows.map(function (r) { return r.node; })));

    function refresh() {
      var any = draft.restart && draft.days.length || draft.off || draft.update && draft.udays.length;
      var n = members.length - members.filter(function (ct) { return skip.indexOf(ct.name) !== -1; }).length;
      headTitle.textContent = o.head(n, members.length);
      rows.forEach(function (r) {
        var own = SF.store.viewOf(o.own(r.ct));
        var ownText = [own.restart, own.off, own.update].filter(Boolean).join(' · ');
        r.sub.textContent = o.line(skip.indexOf(r.ct.name) === -1, !!any, own.any, ownText);
      });
    }
    refresh();

    openDialog({
      title: o.title,
      lead: o.lead,
      sub: U.el('div.sf-sch-state', { text: o.sub }),
      parts: parts,
      after: list,
      draft: draft,
      save: function (schedule) {
        /* Only members still in it: one that left needs no exception. */
        schedule.skip = skip.filter(function (name) {
          return members.some(function (ct) { return ct.name === name; });
        });
        return o.save(schedule);
      },
      onSaved: o.onSaved
    });
  }
  SCH.openGroup = openGroup;

  /* ---------------------------------------------------------------------
   * Shared: the draft, the three parts, the dialog
   * ------------------------------------------------------------------- */
  function draftOf(saved) {
    saved = saved || {};
    return {
      restart: !!saved.restart,
      days: saved.restart ? saved.restart.days.slice() : FRESH.days.slice(),
      time: saved.restart ? saved.restart.time : FRESH.time,
      off: !!saved.off,
      stop: saved.off ? saved.off.stop : FRESH.stop,
      start: saved.off ? saved.off.start : FRESH.start,
      update: !!saved.update,
      udays: saved.update ? saved.update.days.slice() : FRESH.udays.slice(),
      utime: saved.update ? saved.update.time : FRESH.utime
    };
  }

  /* The three parts, built once per dialog: their sections, and the time
   * picker they share (one wheel open at a time). onChange runs after a
   * switch or a day changes. */
  function partsOf(draft, desc, onChange, updateNote) {
    var times = timePicker(root.matchMedia ? root.matchMedia(TOUCH).matches : false);
    var changed = onChange || function () {};

    var restartBody = U.el('div.sf-sch-sub', null, [
      dayGroup('Restart days', draft.days, changed),
      times.group([['Time', 'Restart time', draft.time, function (v) { draft.time = v; }]])
    ]);
    var offBody = U.el('div.sf-sch-sub', null, [
      times.group([
        ['Stop at', 'Stop at', draft.stop, function (v) { draft.stop = v; }],
        ['Start at', 'Start at', draft.start, function (v) { draft.start = v; }]
      ])
    ]);
    var summary = U.el('p.sf-sch-sum', { 'aria-live': 'polite' });
    function sum() {
      summary.textContent = draft.udays.length
        ? 'Checks ' + daysText(draft.udays) + ' at ' + draft.utime + ', and installs a new version when there is one.'
        : 'Pick at least one day.';
    }
    var updateBody = U.el('div.sf-sch-sub', null, [
      dayGroup('Update days', draft.udays, function () { sum(); changed(); }),
      times.group([['Time', 'Update time', draft.utime, function (v) { draft.utime = v; sum(); }]]),
      summary,
      updateNote || null
    ]);
    sum();

    return [
      section('restart', 'Restart', desc.restart, 'Restart on a schedule', draft.restart, restartBody,
              function (on) { draft.restart = on; changed(); }, true),
      section('power', 'Off hours', desc.off, 'Turn off for some hours', draft.off, offBody,
              function (on) { draft.off = on; changed(); }),
      section('download', 'Auto-update', desc.update, 'Update automatically', draft.update, updateBody,
              function (on) { draft.update = on; changed(); })
    ];
  }

  function openDialog(o) {
    var draft = o.draft;
    var error = U.el('div.sf-ed-error.sf-sch-error', { role: 'alert' });
    var body = U.el('div.sf-sch', null, [o.before || null].concat(o.parts, [o.after || null, error]));

    var entry;
    var save = U.el('button.sf-btn.sf-btn-primary', { type: 'button', onClick: submit }, 'Save');
    var footer = U.el('div.sf-dialog-foot', null, [
      U.el('span.sf-foot-spacer'),
      U.el('button.sf-btn', { type: 'button', onClick: function () { entry.close(); } }, 'Cancel'),
      save
    ]);

    entry = SF.dialog.open({
      title: o.title, lead: o.lead, sub: o.sub,
      body: body, footer: footer, width: '460px', sheet: true
    });

    function submit() {
      error.textContent = '';
      /* No day picked means no restart and no update, as the table would
       * show it. */
      var restart = draft.restart && draft.days.length;
      var update = draft.update && draft.udays.length;
      if (restart && !draft.time) return fail('Pick a time for the restart');
      if (draft.off && (!draft.stop || !draft.start)) return fail('Off hours need a stop time and a start time');
      if (draft.off && draft.stop === draft.start) return fail('Off hours need a stop time and a different start time');
      if (update && !draft.utime) return fail('Pick a time for the update');

      var schedule = {
        restart: restart ? { days: sorted(draft.days), time: draft.time } : null,
        off: draft.off ? { stop: draft.stop, start: draft.start } : null,
        update: update ? { days: sorted(draft.udays), time: draft.utime } : null
      };

      save.disabled = true;
      save.textContent = 'Saving…';
      o.save(schedule)
        .then(function (data) {
          entry.close();
          o.onSaved(data);
        })
        .catch(function (err) {
          save.disabled = false;
          save.textContent = 'Save';
          fail(err.message || 'Could not save the schedule');
        });
    }

    function fail(text) { error.textContent = text; }
  }

  function sorted(days) { return days.slice().sort(function (a, b) { return a - b; }); }

  /* "every day", "Monday to Friday", "at weekends", "on Mon, Thu". */
  function daysText(days) {
    var key = sorted(days).join();
    if (days.length === 7) return 'every day';
    if (key === '1,2,3,4,5') return 'Monday to Friday';
    if (key === '6,7') return 'at weekends';
    return 'on ' + sorted(days).map(function (d) { return DAYS[d - 1][2].slice(0, 3); }).join(', ');
  }

  /* Seven day buttons, Mo to Su; pressed = picked. Changes the list in
   * place. */
  function dayGroup(label, days, onChange) {
    return U.el('div.sf-sch-days', { role: 'group', 'aria-label': label }, DAYS.map(function (d) {
      var button = U.el('button.sf-sch-day', {
        type: 'button',
        'aria-label': d[2],
        'aria-pressed': String(days.indexOf(d[0]) !== -1),
        onClick: function () {
          var i = days.indexOf(d[0]);
          if (i === -1) days.push(d[0]); else days.splice(i, 1);
          button.setAttribute('aria-pressed', String(i === -1));
          onChange();
        }
      }, d[1]);
      return button;
    }));
  }

  /* One part: its icon, name and line, its switch, and what it needs when
   * on (hidden while off). */
  function section(glyph, title, desc, label, on, sub, onToggle, first) {
    var state = on;
    var track = U.el('button.sf-switch', {
      type: 'button',
      'data-state': state ? 'on' : 'off',
      'aria-pressed': String(state),
      'aria-label': label,
      'data-autofocus': first ? '' : null,
      onClick: function () {
        state = !state;
        track.dataset.state = state ? 'on' : 'off';
        track.setAttribute('aria-pressed', String(state));
        if (sub) sub.hidden = !state;
        onToggle(state);
      }
    }, [U.el('span.sf-switch-knob', { 'aria-hidden': 'true' })]);

    if (sub) sub.hidden = !state;
    return U.el('div.sf-sch-sec', null, [
      U.el('div.sf-sch-head', null, [
        U.el('span.sf-sch-ic', null, [U.glyph(glyph)]),
        U.el('div.sf-sch-text', null, [
          U.el('span.sf-sch-title', { text: title }),
          U.el('span.sf-sch-desc', { text: desc })
        ]),
        track
      ]),
      sub
    ]);
  }

  /* ---------------------------------------------------------------------
   * Times
   *
   *   group([[label, name, value, onChange], ...])  ->  element
   *
   * The browser's own time field, or on a touch screen a row per time in
   * one box, each opening a wheel under it: hours and minutes, five of each
   * in view, the picked one on the band. A wheel turns with a finger, the
   * mouse wheel or the arrow keys, and a tap on a number picks it. Minutes
   * go in fives; a time set elsewhere to another minute keeps it.
   * ------------------------------------------------------------------- */
  var ROW = 32;

  function timePicker(wheel) {
    var open = null;

    return {
      group: function (items) {
        if (!wheel) {
          var fields = items.map(function (it) { return nativeField(it[0], it[2], it[3]); });
          return fields.length === 1 ? fields[0] : U.el('div.sf-sch-pair', null, fields);
        }
        var box = U.el('div.sf-tw-group');
        items.forEach(function (it) { wheelField(box, it[0], it[1], it[2], it[3]); });
        return box;
      }
    };

    function wheelField(box, label, name, value, onChange) {
      var t = split(value);
      var shown = U.el('span.sf-tw-value', { text: value });
      var row = U.el('button.sf-tw-row', {
        type: 'button', 'aria-expanded': 'false',
        onClick: function () { toggle(open === field ? null : field); }
      }, [U.el('span.sf-tw-label', { text: label }), shown, U.glyph('clock')]);

      var hours = column('Hour', function () { return t.h; }, function (v) { t.h = v; put(); },
                         function (v, o) { return (v + o + 24) % 24; });
      var mins = column('Minutes', function () { return t.m; }, function (v) { t.m = v; put(); }, stepMinute);
      var panel = U.el('div.sf-tw-wheel', { role: 'group', 'aria-label': name, hidden: true }, [
        U.el('span.sf-tw-band', { 'aria-hidden': 'true' }),
        hours.node,
        U.el('span.sf-tw-colon', { 'aria-hidden': 'true', text: ':' }),
        mins.node
      ]);
      var field = { row: row, panel: panel };

      function put() {
        var v = pad(t.h) + ':' + pad(t.m);
        shown.textContent = v;
        hours.draw();
        mins.draw();
        onChange(v);
      }

      box.appendChild(row);
      box.appendChild(panel);
    }

    function toggle(field) {
      if (open) {
        open.row.setAttribute('aria-expanded', 'false');
        open.row.classList.remove('is-open');
        open.panel.hidden = true;
      }
      open = field;
      if (!field) return;
      field.row.setAttribute('aria-expanded', 'true');
      field.row.classList.add('is-open');
      field.panel.hidden = false;
      if (field.panel.scrollIntoView) field.panel.scrollIntoView({ block: 'nearest' });
    }
  }

  /* One wheel: get and set its value, and step(value, by) for its
   * neighbours. */
  function column(label, get, set, step) {
    var items = [-2, -1, 0, 1, 2].map(function (o) {
      return U.el('span.sf-tw-i' + (o === 0 ? '.is-cur' : Math.abs(o) === 1 ? '.is-near' : ''), { 'data-o': String(o) });
    });
    var track = U.el('div.sf-tw-track', null, items);
    var node = U.el('div.sf-tw-col', {
      role: 'spinbutton', tabindex: '0', 'aria-label': label,
      onKeydown: function (e) {
        if (e.key === 'ArrowUp') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); move(-1); }
      }
    }, [track]);

    function at(o) {
      var v = get();
      for (var i = 0; i < Math.abs(o); i++) v = step(v, o > 0 ? 1 : -1);
      return v;
    }
    function move(by) { set(at(by)); }

    function draw() {
      items.forEach(function (item) { item.textContent = pad(at(Number(item.dataset.o))); });
      node.setAttribute('aria-valuenow', String(get()));
      node.setAttribute('aria-valuetext', pad(get()));
    }

    /* A finger or the mouse: a row's height of travel turns it one step,
     * the numbers following under the finger; a press that hardly moved is
     * a tap on the number under it. */
    var drag = null;
    node.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button > 0) return;
      drag = { y: e.clientY, from: e.clientY, item: e.target.closest('.sf-tw-i') };
      node.setPointerCapture(e.pointerId);
      node.classList.add('is-dragging');
    });
    node.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dy = e.clientY - drag.y;
      while (dy <= -ROW) { move(1); drag.y -= ROW; dy += ROW; }
      while (dy >= ROW) { move(-1); drag.y += ROW; dy -= ROW; }
      track.style.transform = 'translateY(' + dy + 'px)';
    });
    function end(e) {
      if (!drag) return;
      var tap = Math.abs(e.clientY - drag.from) < 6 && drag.item;
      if (e.type === 'pointerup' && tap) move(Number(drag.item.dataset.o));
      drag = null;
      track.style.transform = '';
      node.classList.remove('is-dragging');
    }
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);

    /* A mouse wheel or a trackpad: the same row's height of scroll a step. */
    var spun = 0;
    node.addEventListener('wheel', function (e) {
      e.preventDefault();
      spun += e.deltaMode === 1 ? e.deltaY * ROW : e.deltaY;
      while (spun >= ROW) { move(1); spun -= ROW; }
      while (spun <= -ROW) { move(-1); spun += ROW; }
    }, { passive: false });

    draw();
    return { node: node, draw: draw };
  }

  /* The next or previous five-minute mark; from a minute between marks,
   * the mark either side of it. */
  function stepMinute(m, by) {
    if (by > 0) return (Math.floor(m / 5) * 5 + 5) % 60;
    return m % 5 ? Math.floor(m / 5) * 5 : (m + 55) % 60;
  }

  function nativeField(label, value, onChange) {
    return U.el('label.sf-sch-field', null, [
      U.el('span', { text: label }),
      U.el('input.sf-input.sf-sch-time', {
        type: 'time',
        value: value,
        onInput: function (e) { onChange(e.target.value); }
      })
    ]);
  }

  function split(v) {
    var p = (v || '00:00').split(':');
    return { h: Number(p[0]) || 0, m: Number(p[1]) || 0 };
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
})(window);
