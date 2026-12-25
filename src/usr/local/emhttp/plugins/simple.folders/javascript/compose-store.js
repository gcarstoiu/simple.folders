/* simple.folders - the Compose tab's state.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * The Compose tab draws Compose Manager's stacks the way the Docker tab
 * draws folders: a stack is a folder whose members are its containers.
 * Everything comes from include/Stacks.php in one request; CPU and memory
 * from the same dockerload channel the Docker tab uses.
 *
 * Container status and its line under it are the Docker tab's own rules
 * (store.js), so a container reads the same on both tabs.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var C = SF.compose = SF.compose || {};

  var listeners = [];
  var liveListeners = [];

  /* The Compose tab's movable columns; the keys match lib/Columns.php's
   * compose layout. */
  var COLUMN_KEYS = ['status', 'version', 'schedule', 'network', 'cpu', 'memory', 'autostart'];

  var columnsSave = { timer: null, pending: false };

  var state = {
    /* Which Compose Manager is installed: 'plus', 'original' or ''. */
    plugin: '',
    pluginVersion: '',
    stacks: [],          // Compose Manager's, in start order
    outside: [],         // started some other way: read-only
    containers: [],
    stats: { stacks: 0, containers: 0, running: 0, errors: 0, updates: 0 },

    byName: {},
    live: {},
    busy: {},            // container name or 'stack:<key>' -> label

    columns: { order: COLUMN_KEYS.slice(), hidden: [] },
    schedules: {},       // container name -> schedule (their own)
    stackSchedules: {},  // stack key -> schedule

    filter: '',
    classic: U.pref.get('compose-classic', false),
    expanded: U.pref.get('compose-expanded', {}),

    loaded: false,
    error: null
  };

  var S = C.store = {
    state: state,

    on: function (fn) { listeners.push(fn); },
    emit: function () { listeners.forEach(function (fn) { fn(state); }); },
    onLive: function (fn) { liveListeners.push(fn); },
    emitLive: function () { liveListeners.forEach(function (fn) { fn(state); }); },

    load: function (payload) {
      state.plugin = payload.plugin || '';
      state.pluginVersion = payload.pluginVersion || '';
      state.stacks = payload.stacks || [];
      state.outside = payload.outside || [];
      state.containers = payload.containers || [];
      state.stats = payload.stats || state.stats;
      if (payload.columns && !columnsSave.pending) state.columns = cleanColumns(payload.columns);
      state.schedules = payload.schedules || {};
      state.stackSchedules = payload.stackSchedules || {};
      state.loaded = true;
      state.error = null;

      state.byName = {};
      state.containers.forEach(function (ct) { state.byName[ct.name] = ct; });

      /* Folded unless opened: a stack's containers are its business, and a
       * list of stacks is what this tab is for. */
      S.emit();
    },

    fail: function (message) {
      state.error = message;
      state.loaded = true;
      S.emit();
    },

    /* "<id>;<cpu>%;<used> / <limit>", as on the Docker tab. */
    applyLive: function (text) {
      var seen = {};
      String(text).split('\n').forEach(function (line) {
        var parts = line.split(';');
        if (parts.length < 3) return;
        var ct = S.byId(parts[0].trim());
        if (!ct) return;
        seen[ct.name] = true;
        state.live[ct.name] = { cpu: parseFloat(parts[1]) || 0, mem: parseMem(parts[2].split('/')[0]) };
      });
      Object.keys(state.live).forEach(function (name) { if (!seen[name]) delete state.live[name]; });
      S.emitLive();
    },

    /* ------------------------------------------------------------------
     * Lookups
     * ---------------------------------------------------------------- */
    byId: function (id) {
      for (var i = 0; i < state.containers.length; i++) {
        var ct = state.containers[i];
        if (ct.id.indexOf(id) === 0 || id.indexOf(ct.id) === 0) return ct;
      }
      return null;
    },

    container: function (name) { return state.byName[name] || null; },

    stack: function (key) {
      var all = state.stacks.concat(state.outside);
      for (var i = 0; i < all.length; i++) if (all[i].key === key) return all[i];
      return null;
    },

    stackOf: function (name) {
      var all = state.stacks.concat(state.outside);
      for (var i = 0; i < all.length; i++) {
        if ((all[i].containers || []).indexOf(name) !== -1) return all[i];
      }
      return null;
    },

    members: function (stack) {
      return (stack.containers || []).map(S.container).filter(Boolean);
    },

    plus: function () { return state.plugin === 'plus'; },

    /* ------------------------------------------------------------------
     * Derived
     * ---------------------------------------------------------------- */

    /* A stack being acted on marks every container in it. */
    status: function (ct) {
      var stack = S.stackOf(ct.name);
      var label = state.busy[ct.name] || (stack && state.busy['stack:' + stack.key]);
      if (label) return { kind: 'busy', label: label };
      return SF.store.status(ct);
    },

    statusDetail: function (ct) {
      if (S.status(ct).kind === 'busy') return null;
      return SF.store.statusDetail(ct);
    },

    /* Exited with a code that is not a normal stop (0, or 143 for SIGTERM). */
    failed: function (ct) {
      if (ct.state === 'running' || ct.state === 'paused') return false;
      var code = ct.exitCode;
      return code !== null && code !== undefined && code !== 0 && code !== 143;
    },

    /* What a container's update says on this tab: Compose Manager Plus's
     * own check (the stack payload carries it); the original has none. */
    update: function (ct) { return ct.composeUpdate === 1 ? 1 : 0; },

    cpu: function (ct) {
      var live = state.live[ct.name];
      return ct.state === 'running' && live ? live.cpu : null;
    },

    mem: function (ct) {
      var live = state.live[ct.name];
      return ct.state === 'running' && live ? live.mem : null;
    },

    summary: function (stack) {
      var members = S.members(stack);
      var running = 0, paused = 0, stopped = 0, updates = 0, busy = 0;
      var unhealthy = 0, restarting = 0, errors = 0;
      var cpu = 0, mem = 0, haveCpu = false, haveMem = false;
      var nets = {};

      members.forEach(function (ct) {
        if (S.status(ct).kind === 'busy') busy++;
        if (ct.run === 'restarting') { restarting++; stopped++; }
        else if (ct.state === 'running') { running++; if (ct.health === 'unhealthy') unhealthy++; }
        else if (ct.state === 'paused') paused++;
        else stopped++;
        if (S.failed(ct) && ct.run !== 'restarting') errors++;
        if (S.update(ct) === 1) updates++;
        var c = S.cpu(ct), m = S.mem(ct);
        if (c !== null) { cpu += c; haveCpu = true; }
        if (m !== null) { mem += m; haveMem = true; }
        if (ct.network) nets[ct.network] = (nets[ct.network] || 0) + 1;
      });

      /* The network most of its containers are on. */
      var network = '';
      Object.keys(nets).forEach(function (n) { if (!network || nets[n] > nets[network]) network = n; });

      return {
        members: members,
        total: members.length,
        running: running, paused: paused, stopped: stopped,
        updates: updates, busy: busy,
        unhealthy: unhealthy, restarting: restarting, errors: errors,
        allRunning: members.length > 0 && running === members.length,
        cpu: haveCpu ? cpu : null,
        mem: haveMem ? mem : null,
        network: network,
        more: Object.keys(nets).length - (network ? 1 : 0)
      };
    },

    /* ------------------------------------------------------------------
     * Preferences: fold state, filter, Classic view - this tab's own
     * ---------------------------------------------------------------- */
    isExpanded: function (key) {
      if (state.filter) return true;
      return state.expanded[key] === true;
    },

    toggle: function (key) {
      state.expanded[key] = !S.isExpanded(key);
      U.pref.set('compose-expanded', state.expanded);
      S.emit();
    },

    setAllExpanded: function (open) {
      state.stacks.concat(state.outside).forEach(function (s) { state.expanded[s.key] = open; });
      U.pref.set('compose-expanded', state.expanded);
      S.emit();
    },

    anyExpanded: function () {
      return state.stacks.concat(state.outside).some(function (s) { return S.isExpanded(s.key); });
    },

    setFilter: function (value) { state.filter = value; S.emit(); },

    setClassic: function (on) {
      state.classic = on;
      U.pref.set('compose-classic', on);
      S.emit();
    },

    /* ------------------------------------------------------------------
     * Columns, saved on the server beside the Docker tab's
     * ---------------------------------------------------------------- */
    columnKeys: function () { return COLUMN_KEYS.slice(); },

    columns: function () {
      return state.columns.order.map(function (key) {
        return { key: key, shown: state.columns.hidden.indexOf(key) === -1 };
      });
    },

    setColumns: function (order, hidden) {
      state.columns = cleanColumns({ order: order, hidden: hidden });
      S.emit();
      columnsSave.pending = true;
      clearTimeout(columnsSave.timer);
      columnsSave.timer = setTimeout(function () {
        var sent = state.columns;
        SF.api.saveColumns(sent.order, sent.hidden, 'compose')
          .catch(function (err) { SF.jobs.toast('Could not save the columns: ' + err.message, 'error'); })
          .then(function () { if (state.columns === sent) columnsSave.pending = false; });
      }, 400);
    },

    resetColumns: function () { S.setColumns(COLUMN_KEYS.slice(), []); },

    /* ------------------------------------------------------------------
     * Schedules
     * ---------------------------------------------------------------- */
    schedule: function (name) { return state.schedules[name] || null; },
    stackSchedule: function (key) { return state.stackSchedules[key] || null; },

    setSchedules: function (containers, stacks) {
      state.schedules = containers || {};
      state.stackSchedules = stacks || {};
      S.emit();
    },

    /* The stack whose schedule covers a container, as a folder's does. */
    followedStack: function (name) {
      var stack = S.stackOf(name);
      var s = stack && S.stackSchedule(stack.key);
      return s && (s.skip || []).indexOf(name) === -1 ? stack : null;
    },

    scheduleView: function (name) {
      var stack = S.followedStack(name);
      var view = SF.store.viewOf(stack ? S.stackSchedule(stack.key) : S.schedule(name));
      view.from = stack;
      return view;
    },

    stackScheduleView: function (stack) { return SF.store.viewOf(S.stackSchedule(stack.key)); },

    /* ------------------------------------------------------------------
     * Jobs
     * ---------------------------------------------------------------- */
    setBusy: function (name, label) {
      if (label) state.busy[name] = label; else delete state.busy[name];
      S.emit();
    },

    clearBusy: function () { state.busy = {}; S.emit(); },

    /* ------------------------------------------------------------------
     * Filtering: a stack whose name matches shows all its containers;
     * otherwise only the matching ones. Stacks with no match are hidden.
     * ---------------------------------------------------------------- */
    visible: function (list) {
      var q = state.filter;
      var out = [];
      list.forEach(function (stack) {
        var members = S.members(stack);
        if (!q || U.matches(stack.name, q)) { out.push({ stack: stack, members: members }); return; }
        var hits = members.filter(function (ct) { return U.matches(ct.name, q); });
        if (hits.length) out.push({ stack: stack, members: hits });
      });
      return out;
    }
  };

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

  function parseMem(text) {
    var m = String(text).trim().match(/^([\d.]+)\s*([KMGT]?i?B)$/i);
    if (!m) return 0;
    var scale = { B: 1, KB: 1e3, KIB: 1024, MB: 1e6, MIB: 1048576,
                  GB: 1e9, GIB: 1073741824, TB: 1e12, TIB: 1099511627776 };
    return parseFloat(m[1]) * (scale[m[2].toUpperCase()] || 1);
  }
})(window);
