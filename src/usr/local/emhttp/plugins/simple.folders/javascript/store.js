/* simple.folders - client-side state and the values derived from it.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * One object holds everything the table draws from. Anything that changes it
 * calls emit(), and app.js re-renders. Derived values (folder status summary,
 * CPU/memory sums, update counts) are computed here so render.js only
 * arranges DOM and the rules live in one place.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;

  var listeners = [];
  var liveListeners = [];

  /* Today's column order; the keys match SF_COLUMN_KEYS in lib/Columns.php. */
  var COLUMN_KEYS = ['status', 'version', 'schedule', 'network', 'cport', 'lan', 'cpu', 'memory', 'autostart'];

  /* ISO weekdays, as lib/Schedules.php stores them: 1 = Monday. */
  var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  /* A layout change waiting to be saved, or on its way. While one is, a
   * refresh must not put the old layout back. */
  var columnsSave = { timer: null, pending: false };

  var state = {
    folders: [],
    containers: [],
    loose: [],
    /* Unraid's autostart order - the real boot order, and what a global
     * Start/Stop follows. */
    order: [],
    stats: { containers: 0, running: 0, folders: 0, updates: 0 },

    byName: {},          // name -> container
    live: {},            // name -> {cpu, mem}   from the dockerload channel
    busy: {},            // name -> label        while a job is acting on it

    /* Which columns show and in what order, from the server (lib/Columns.php).
     * Container and the row menu are not listed: they never move or hide. */
    columns: { order: COLUMN_KEYS.slice(), hidden: [] },

    /* Restart, off hours and auto-update, by container name and by folder
     * id (lib/Schedules.php). */
    schedules: {},
    folderSchedules: {},

    filter: '',
    classic: U.pref.get('classic', false),
    expanded: U.pref.get('expanded', {}),    // folder id -> bool

    loaded: false,
    error: null
  };

  var S = SF.store = {
    state: state,

    on: function (fn) { listeners.push(fn); },
    emit: function () { listeners.forEach(function (fn) { fn(state); }); },

    /* CPU and memory arrive about once a second. Rebuilding the table that
     * often threw away the card's horizontal scroll position (and any focus
     * in the filter box) roughly once a second, which on a phone - where the
     * table has to be scrolled sideways - made it snap back to the left
     * constantly. Live figures therefore get their own channel, and the
     * renderer patches just those cells in place. */
    onLive: function (fn) { liveListeners.push(fn); },
    emitLive: function () { liveListeners.forEach(function (fn) { fn(state); }); },

    /* ------------------------------------------------------------------
     * Ingest
     * ---------------------------------------------------------------- */
    load: function (payload) {
      state.folders    = payload.folders || [];
      state.containers = payload.containers || [];
      state.loose      = payload.loose || [];
      state.order      = payload.order || [];
      state.stats      = payload.stats || state.stats;
      if (payload.columns && !columnsSave.pending) state.columns = cleanColumns(payload.columns);
      state.schedules  = payload.schedules || {};
      state.folderSchedules = payload.folderSchedules || {};
      state.loaded     = true;
      state.error      = null;

      state.byName = {};
      state.containers.forEach(function (ct) { state.byName[ct.name] = ct; });

      /* A folder created in another tab should open, not arrive collapsed
       * with no way to tell it is new. Default to expanded. */
      state.folders.forEach(function (f) {
        if (!(f.id in state.expanded)) state.expanded[f.id] = true;
      });

      S.emit();
    },

    fail: function (message) {
      state.error = message;
      state.loaded = true;
      S.emit();
    },

    /* CPU and memory arrive over nchan as "<id>;<cpu>%;<used> / <limit>". */
    applyLive: function (text) {
      var seen = {};
      String(text).split('\n').forEach(function (line) {
        var parts = line.split(';');
        if (parts.length < 3) return;

        var ct = S.byId(parts[0].trim());
        if (!ct) return;

        seen[ct.name] = true;
        state.live[ct.name] = {
          cpu: parseFloat(parts[1]) || 0,
          mem: parseMem(parts[2].split('/')[0])
        };
      });

      /* Anything docker stats no longer reports is not running. */
      Object.keys(state.live).forEach(function (name) {
        if (!seen[name]) delete state.live[name];
      });

      S.emitLive();
    },

    /* ------------------------------------------------------------------
     * Lookups
     * ---------------------------------------------------------------- */
    byId: function (id) {
      for (var i = 0; i < state.containers.length; i++) {
        /* docker stats reports the short id; ours may be longer. */
        if (state.containers[i].id.indexOf(id) === 0 || id.indexOf(state.containers[i].id) === 0) {
          return state.containers[i];
        }
      }
      return null;
    },

    container: function (name) { return state.byName[name] || null; },

    folder: function (id) {
      for (var i = 0; i < state.folders.length; i++) if (state.folders[i].id === id) return state.folders[i];
      return null;
    },

    folderOf: function (name) {
      for (var i = 0; i < state.folders.length; i++) {
        if (state.folders[i].resolved.indexOf(name) !== -1) return state.folders[i];
      }
      return null;
    },

    members: function (folder) {
      return (folder.resolved || []).map(S.container).filter(Boolean);
    },

    /* ------------------------------------------------------------------
     * Derived
     * ---------------------------------------------------------------- */

    /* A container's effective status, with any in-flight job taking
     * precedence - a row must not claim "Running" while it is being stopped.
     * Restarting and unhealthy are their own kinds: each has its own marker
     * shape, so neither relies on colour alone. */
    status: function (ct) {
      if (state.busy[ct.name]) return { kind: 'busy', label: state.busy[ct.name] };
      if (ct.run === 'restarting') return { kind: 'restarting', label: 'Restarting' };
      if (ct.state === 'running') {
        return ct.health === 'unhealthy'
          ? { kind: 'unhealthy', label: 'Unhealthy' }
          : { kind: 'running', label: 'Running' };
      }
      if (ct.state === 'paused')  return { kind: 'paused',  label: 'Paused' };
      return { kind: 'stopped', label: 'Stopped' };
    },

    /* The line under the status: how long it has been up, its health, or how
     * it last exited. Exit codes 0 and 143 (SIGTERM) are a normal stop; any
     * other code is flagged. Null while a job is acting on the container. */
    statusDetail: function (ct) {
      if (state.busy[ct.name]) return null;
      var since = ct.since || '';
      if (ct.run === 'restarting') {
        return { text: joinDot(ct.exitCode !== null && ct.exitCode !== undefined ? 'exit ' + ct.exitCode : '', since), warn: true };
      }
      if (ct.state === 'running' || ct.state === 'paused') {
        if (ct.state === 'running' && ct.health === 'starting') return { text: 'health check pending', warn: false };
        var up = since ? 'up ' + since : '';
        return up || ct.health === 'healthy'
          ? { text: joinDot(up, ct.state === 'running' && ct.health === 'healthy' ? 'healthy' : ''), warn: false }
          : null;
      }
      if (ct.run === 'created') return { text: 'never started', warn: false };
      var code = ct.exitCode;
      var bad = code !== null && code !== undefined && code !== 0 && code !== 143;
      if (bad) return { text: joinDot('exit ' + code, since), warn: true };
      return since ? { text: since, warn: false } : null;
    },

    /* Running, excluding a container stuck restarting: Docker reports those
     * as running between attempts, but nothing is being served. */
    isRunning: function (ct) { return ct.state === 'running' && ct.run !== 'restarting'; },

    cpu: function (ct) {
      var live = state.live[ct.name];
      return ct.state === 'running' && live ? live.cpu : null;
    },

    mem: function (ct) {
      var live = state.live[ct.name];
      return ct.state === 'running' && live ? live.mem : null;
    },

    /* Everything the folder row needs in one pass (spec 4.4). */
    summary: function (folder) {
      var members = S.members(folder);
      var running = 0, paused = 0, stopped = 0, updates = 0, busy = 0;
      var unhealthy = 0, restarting = 0;
      var cpu = 0, mem = 0, haveCpu = false, haveMem = false;

      members.forEach(function (ct) {
        var status = S.status(ct);
        if (status.kind === 'busy') busy++;

        if (ct.run === 'restarting') { restarting++; stopped++; }
        else if (ct.state === 'running') { running++; if (ct.health === 'unhealthy') unhealthy++; }
        else if (ct.state === 'paused') paused++;
        else stopped++;

        if (ct.update === 1) updates++;

        var c = S.cpu(ct), m = S.mem(ct);
        if (c !== null) { cpu += c; haveCpu = true; }
        if (m !== null) { mem += m; haveMem = true; }
      });

      return {
        members: members,
        total: members.length,
        running: running,
        paused: paused,
        stopped: stopped,
        updates: updates,
        busy: busy,
        unhealthy: unhealthy,
        restarting: restarting,
        allRunning: members.length > 0 && running === members.length,
        cpu: haveCpu ? cpu : null,
        mem: haveMem ? mem : null,
        autostart: autostartState(members)
      };
    },

    /* ------------------------------------------------------------------
     * UI preferences
     * ---------------------------------------------------------------- */
    isExpanded: function (id) {
      /* While filtering, every folder still shown is expanded (spec 10). */
      if (state.filter) return true;
      return state.expanded[id] !== false;
    },

    toggle: function (id) {
      state.expanded[id] = !S.isExpanded(id);
      U.pref.set('expanded', state.expanded);
      S.emit();
    },

    setAllExpanded: function (open) {
      state.folders.forEach(function (f) { state.expanded[f.id] = open; });
      U.pref.set('expanded', state.expanded);
      S.emit();
    },

    anyExpanded: function () {
      return state.folders.some(function (f) { return S.isExpanded(f.id); });
    },

    setFilter: function (value) { state.filter = value; S.emit(); },

    setClassic: function (on) {
      state.classic = on;
      U.pref.set('classic', on);
      S.emit();
    },

    /* ------------------------------------------------------------------
     * Columns
     * ---------------------------------------------------------------- */
    columnKeys: function () { return COLUMN_KEYS.slice(); },

    /* The movable columns in table order, each with whether it shows. */
    columns: function () {
      return state.columns.order.map(function (key) {
        return { key: key, shown: state.columns.hidden.indexOf(key) === -1 };
      });
    },

    setColumns: function (order, hidden) {
      state.columns = cleanColumns({ order: order, hidden: hidden });
      S.emit();

      /* Dragging changes the order many times a second; save once it
       * settles. The flash drive should not take a write per pixel. */
      columnsSave.pending = true;
      clearTimeout(columnsSave.timer);
      columnsSave.timer = setTimeout(function () {
        var sent = state.columns;
        SF.api.saveColumns(sent.order, sent.hidden)
          .catch(function (err) { if (SF.jobs) SF.jobs.toast('Could not save the columns: ' + err.message, 'error'); })
          .then(function () { if (state.columns === sent) columnsSave.pending = false; });
      }, 400);
    },

    resetColumns: function () { S.setColumns(COLUMN_KEYS.slice(), []); },

    /* ------------------------------------------------------------------
     * Schedules
     * ---------------------------------------------------------------- */
    /* A container's own schedule, and a folder's. */
    schedule: function (name) { return state.schedules[name] || null; },
    folderSchedule: function (id) { return state.folderSchedules[id] || null; },

    setSchedules: function (map, folderMap) {
      state.schedules = map || {};
      state.folderSchedules = folderMap || {};
      S.emit();
    },

    /* The folder whose schedule covers a container: its folder has one and
     * does not skip it. Its own schedule is set aside meanwhile. */
    followedFolder: function (name) {
      var folder = S.folderOf(name);
      var s = folder && S.folderSchedule(folder.id);
      return s && (s.skip || []).indexOf(name) === -1 ? folder : null;
    },

    /* What a schedule says, as the chips and the popovers show it:
     * "Mon, Thu 04:00", "Off 01:00–07:00", "Update daily 03:00". */
    viewOf: function (s) {
      s = s || {};
      var restart = s.restart && s.restart.days.length ? S.daysShort(s.restart.days) + ' ' + s.restart.time : null;
      var off = s.off ? 'Off ' + s.off.stop + '–' + s.off.start : null;
      var update = null;
      if (s.update && s.update.days.length) {
        var when = S.daysShort(s.update.days);
        update = 'Update ' + (when === 'Daily' ? 'daily' : when) + ' ' + s.update.time;
      }
      return {
        restart: restart, off: off, update: update,
        any: !!(restart || off || update),
        hint: restart || off || update || ''
      };
    },

    /* "Daily", "Mon–Fri", or the days by name. */
    daysShort: function (days) {
      return days.length === 7 ? 'Daily'
        : days.join() === '1,2,3,4,5' ? 'Mon–Fri'
        : days.map(function (d) { return DAYS[d - 1]; }).join(', ');
    },

    /* What runs for a container: its folder's schedule while that covers
     * it (from = the folder), else its own. */
    scheduleView: function (name) {
      var folder = S.followedFolder(name);
      var view = S.viewOf(folder ? S.folderSchedule(folder.id) : S.schedule(name));
      view.from = folder;
      return view;
    },

    folderScheduleView: function (folder) { return S.viewOf(S.folderSchedule(folder.id)); },

    /* How many of a folder's members have a schedule. */
    scheduledCount: function (folder) {
      return S.members(folder).filter(function (ct) { return S.scheduleView(ct.name).any; }).length;
    },

    setBusy: function (name, label) {
      if (label) state.busy[name] = label; else delete state.busy[name];
      S.emit();
    },

    clearBusy: function () { state.busy = {}; S.emit(); },

    /* ------------------------------------------------------------------
     * Filtering (spec 10)
     *
     * A folder whose own name matches shows all its members; otherwise it
     * shows only matching members. Folders with no match are hidden.
     * ---------------------------------------------------------------- */
    visibleFolders: function () {
      var q = state.filter;
      if (!q) {
        return state.folders.map(function (f) { return { folder: f, members: S.members(f) }; });
      }

      var out = [];
      state.folders.forEach(function (f) {
        var members = S.members(f);
        if (U.matches(f.name, q)) { out.push({ folder: f, members: members }); return; }

        var hits = members.filter(function (ct) { return U.matches(ct.name, q); });
        if (hits.length) out.push({ folder: f, members: hits });
      });
      return out;
    },

    visibleLoose: function () {
      return state.loose
        .map(S.container)
        .filter(Boolean)
        .filter(function (ct) { return U.matches(ct.name, state.filter); });
    }
  };

  /* Known keys only, each once; anything missing goes in after the column
   * it follows in COLUMN_KEYS - the same rule as sf_columns_clean() on the
   * server. */
  function cleanColumns(raw) {
    var order = [], hidden = [];
    (raw.order || []).forEach(function (k) {
      if (COLUMN_KEYS.indexOf(k) !== -1 && order.indexOf(k) === -1) order.push(k);
    });
    COLUMN_KEYS.forEach(function (k, i) {
      if (order.indexOf(k) !== -1) return;
      var at = i === 0 ? -1 : order.indexOf(COLUMN_KEYS[i - 1]);
      order.splice(at + 1, 0, k);
    });
    (raw.hidden || []).forEach(function (k) {
      if (COLUMN_KEYS.indexOf(k) !== -1 && hidden.indexOf(k) === -1) hidden.push(k);
    });
    return { order: order, hidden: hidden };
  }

  function joinDot(a, b) { return [a, b].filter(Boolean).join(' · '); }

  /* All on / all off / mixed, for the folder's tri-state switch (spec 4.3). */
  function autostartState(members) {
    if (!members.length) return 'off';
    var on = members.filter(function (ct) { return ct.autostart; }).length;
    if (on === 0) return 'off';
    if (on === members.length) return 'on';
    return 'mixed';
  }

  /* docker stats prints "640MiB", "1.53GiB", "512kB"... */
  function parseMem(text) {
    var m = String(text).trim().match(/^([\d.]+)\s*([KMGT]?i?B)$/i);
    if (!m) return 0;
    var value = parseFloat(m[1]);
    var unit = m[2].toUpperCase();
    var scale = { B: 1, KB: 1e3, KIB: 1024, MB: 1e6, MIB: 1048576,
                  GB: 1e9, GIB: 1073741824, TB: 1e12, TIB: 1099511627776 };
    return value * (scale[unit] || 1);
  }
})(window);
