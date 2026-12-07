/* simple.folders - a container's schedule: restart, off hours, auto-update.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Opened from "Schedule…" in the container popover, which the row icon, its
 * ⋮ and a folded folder's icon strip all open. Three parts, each behind its
 * own switch:
 *
 *   Restart      the days picked, at one time
 *   Off hours    stopped every day at one time, started again at another
 *   Auto-update  checked, and updated when there is a new version, at night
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
  var FRESH = { days: [7], time: '04:00', stop: '01:00', start: '07:00' };

  SCH.open = function (ct) {
    var S = SF.store;
    var saved = S.schedule(ct.name) || {};
    var draft = {
      restart: !!saved.restart,
      days: saved.restart ? saved.restart.days.slice() : FRESH.days.slice(),
      time: saved.restart ? saved.restart.time : FRESH.time,
      off: !!saved.off,
      stop: saved.off ? saved.off.stop : FRESH.stop,
      start: saved.off ? saved.off.start : FRESH.start,
      update: !!saved.update
    };

    /* Restart */
    var dayButtons = DAYS.map(function (d) {
      var button = U.el('button.sf-sch-day', {
        type: 'button',
        'aria-label': d[2],
        'aria-pressed': String(draft.days.indexOf(d[0]) !== -1),
        onClick: function () {
          var i = draft.days.indexOf(d[0]);
          if (i === -1) draft.days.push(d[0]); else draft.days.splice(i, 1);
          button.setAttribute('aria-pressed', String(i === -1));
        }
      }, d[1]);
      return button;
    });
    var restartBody = U.el('div.sf-sch-sub', null, [
      U.el('div.sf-sch-days', { role: 'group', 'aria-label': 'Restart days' }, dayButtons),
      timeField('Time', draft.time, function (v) { draft.time = v; })
    ]);

    /* Off hours */
    var offBody = U.el('div.sf-sch-sub', null, [
      U.el('div.sf-sch-pair', null, [
        timeField('Stop at', draft.stop, function (v) { draft.stop = v; }),
        timeField('Start at', draft.start, function (v) { draft.start = v; })
      ])
    ]);

    var error = U.el('div.sf-ed-error.sf-sch-error', { role: 'alert' });

    var body = U.el('div.sf-sch', null, [
      section('restart', 'Restart', 'On the days you pick', 'Restart on a schedule', draft.restart, restartBody,
              function (on) { draft.restart = on; }, true),
      section('power', 'Off hours', 'Stopped every day for a while', 'Turn off for some hours', draft.off, offBody,
              function (on) { draft.off = on; }),
      section('download', 'Auto-update', 'New versions install at night, at ' + S.state.updateAt, 'Update automatically',
              draft.update, null, function (on) { draft.update = on; }),
      error
    ]);

    var entry;
    var save = U.el('button.sf-btn.sf-btn-primary', { type: 'button', onClick: submit }, 'Save');
    var footer = U.el('div.sf-dialog-foot', null, [
      U.el('span.sf-foot-spacer'),
      U.el('button.sf-btn', { type: 'button', onClick: function () { entry.close(); } }, 'Cancel'),
      save
    ]);

    var status = S.status(ct);
    entry = SF.dialog.open({
      title: ct.name,
      lead: SF.render.containerTile(ct, 'sf-sch-tile'),
      sub: U.el('div.sf-sch-state', null, [
        U.el('span.sf-dot.sf-dot-' + status.kind, { 'aria-hidden': 'true' }),
        U.el('span', { text: status.label })
      ]),
      body: body,
      footer: footer,
      width: '460px'
    });

    function submit() {
      error.textContent = '';
      /* No day picked means no restart, as the table would show it. */
      var restart = draft.restart && draft.days.length;
      if (restart && !draft.time) return fail('Pick a time for the restart');
      if (draft.off && (!draft.stop || !draft.start)) return fail('Off hours need a stop time and a start time');
      if (draft.off && draft.stop === draft.start) return fail('Off hours need a stop time and a different start time');

      var schedule = {
        restart: restart ? { days: draft.days.slice().sort(function (a, b) { return a - b; }), time: draft.time } : null,
        off: draft.off ? { stop: draft.stop, start: draft.start } : null,
        update: draft.update
      };

      save.disabled = true;
      save.textContent = 'Saving…';
      SF.api.saveSchedule(ct.name, schedule)
        .then(function (data) {
          entry.close();
          S.setSchedules(data.schedules);
        })
        .catch(function (err) {
          save.disabled = false;
          save.textContent = 'Save';
          fail(err.message || 'Could not save the schedule');
        });
    }

    function fail(text) { error.textContent = text; }
  };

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

  function timeField(label, value, onChange) {
    return U.el('label.sf-sch-field', null, [
      U.el('span', { text: label }),
      U.el('input.sf-input.sf-sch-time', {
        type: 'time',
        value: value,
        onInput: function (e) { onChange(e.target.value); }
      })
    ]);
  }
})(window);
