/* simple.folders - the Compose tab's table.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * The Docker tab's table (render.js) with stacks for folders: a stack row
 * has the folder row's icon, name, icon strip and status bar; its
 * containers unfold under it. Stacks Compose Manager does not hold are
 * listed last, read-only. Cells are built by render.js's own builders, so a
 * container reads the same on both tabs.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var C = SF.compose = SF.compose || {};
  var R = C.render = {};

  var COLUMNS = {
    status:    { label: 'Status',    px: 150 },
    version:   { label: 'Version',   px: 150 },
    schedule:  { label: 'Schedule',  px: 240 },
    network:   { label: 'Network',   px: 150 },
    cpu:       { label: 'CPU',       px: 72 },
    memory:    { label: 'Memory',    px: 92 },
    autostart: { label: 'Autostart', px: 104 }
  };

  R.columnLabel = function (key) { return COLUMNS[key] ? COLUMNS[key].label : key; };

  function kit() { return SF.render.kit; }

  function layout() {
    var w = kit().widths();
    var keys = C.store.columns()
      .filter(function (c) { return c.shown && COLUMNS[c.key]; })
      .map(function (c) { return c.key; });
    var widths = keys.map(function (k) { return COLUMNS[k].px; });
    var count = keys.length + 3;
    return {
      keys: keys,
      grid: [w.first + 'px', 'minmax(' + w.name + 'px, 1fr)']
        .concat(widths.map(function (x) { return x + 'px'; }), [w.last + 'px']).join(' '),
      min: w.first + w.name + w.last + widths.reduce(function (a, x) { return a + x; }, 0)
        + w.gap * (count - 1) + w.pad
    };
  }

  /* ---------------------------------------------------------------------
   * Entry point
   * ------------------------------------------------------------------- */
  R.draw = function (mount) {
    var S = C.store, state = S.state, K = kit();

    U.clear(mount);
    mount.hidden = false;
    mount.appendChild(header());

    if (state.error) { mount.appendChild(K.notice(state.error, 'sf-notice-error')); return; }
    if (!state.loaded) { mount.appendChild(K.notice('Loading stacks…')); return; }
    if (state.classic) {
      mount.appendChild(K.notice('Classic view is on — Compose Manager’s own list is shown above.'));
      return;
    }

    /* The original Compose Manager starts every autostart stack at once,
     * so an order here could not be the start order. */
    if (state.plugin === 'original' && state.stacks.length > 1) {
      mount.appendChild(U.el('p.sf-cm-note', null, [
        U.glyph('info'),
        U.el('span', { text: 'Compose Manager starts every stack set to autostart at the same time. Dragging sets the order of this list only.' })
      ]));
    }

    var managed = S.visible(state.stacks);
    var outside = S.visible(state.outside);

    if (!state.stacks.length && !state.outside.length) {
      mount.appendChild(K.notice('No stacks yet. New stack adds the first one.'));
      mount.appendChild(foot());
      return;
    }
    if (state.filter && !managed.length && !outside.length) {
      mount.appendChild(K.notice('Nothing matches “' + state.filter + '”'));
      return;
    }

    var cols = layout();
    var card = U.el('div.sf-card.sf-cm-card');
    card.style.setProperty('--sf-grid', cols.grid);
    card.style.setProperty('--sf-table-min', cols.min + 'px');
    card.appendChild(columnHeads(cols.keys));

    var body = U.el('div.sf-body');
    managed.forEach(function (entry) { addStack(body, entry, cols.keys); });
    if (outside.length) {
      body.appendChild(K.sectionLabel('Outside Compose Manager', outside.length));
      outside.forEach(function (entry) { addStack(body, entry, cols.keys); });
    }

    card.appendChild(body);
    mount.appendChild(card);
    mount.appendChild(foot());
  };

  function addStack(body, entry, keys) {
    body.appendChild(stackRow(entry.stack, keys));
    if (C.store.isExpanded(entry.stack.key)) {
      entry.members.forEach(function (ct) { body.appendChild(containerRow(ct, entry.stack, keys)); });
    }
  }

  /* CPU and memory only, in place; see render.js's updateLive. */
  R.updateLive = function (mount) {
    var S = C.store, K = kit();
    if (!mount || S.state.classic || !S.state.loaded) return;
    mount.querySelectorAll('.sf-row-ct[data-container]').forEach(function (row) {
      var ct = S.container(row.dataset.container);
      if (!ct) return;
      K.setCell(row, '.sf-cell-cpu', U.cpu(S.cpu(ct)));
      K.setCell(row, '.sf-cell-mem', U.memory(S.mem(ct)));
    });
    mount.querySelectorAll('.sf-row-stack[data-stack]').forEach(function (row) {
      var stack = S.stack(row.dataset.stack);
      if (!stack) return;
      var sum = S.summary(stack);
      K.setCell(row, '.sf-cell-cpu', U.cpu(sum.cpu));
      K.setCell(row, '.sf-cell-mem', U.memory(sum.mem));
    });
  };

  /* ---------------------------------------------------------------------
   * Header
   * ------------------------------------------------------------------- */
  function header() {
    var S = C.store, state = S.state, stats = state.stats;

    /* "5 stacks · 17 containers · 14 running · 1 exited with an error ·
     * 1 update ready" - what needs attention in amber. */
    var trouble = [
      stats.errors ? stats.errors + ' exited with an error' : null,
      stats.unhealthy ? stats.unhealthy + ' unhealthy' : null,
      stats.restarting ? stats.restarting + ' restarting' : null
    ].filter(Boolean);
    var summary = [
      U.plural(stats.stacks, 'stack') + ' · ' + U.plural(stats.containers, 'container') + ' · ' + stats.running + ' running',
      trouble.length ? U.el('span.sf-summary-warn', { text: ' · ' + trouble.join(' · ') }) : null,
      S.plus() && stats.updates ? ' · ' + U.plural(stats.updates, 'update') + ' ready' : null
    ];

    var filter = U.el('input.sf-filter-input', {
      type: 'search',
      value: state.filter,
      placeholder: 'Filter stacks or containers',
      'aria-label': 'Filter stacks or containers',
      onInput: U.debounce(function (e) { S.setFilter(e.target.value.trim()); }, 140)
    });

    var open = S.anyExpanded();
    var any = state.stacks.length + state.outside.length > 0;

    return U.el('header.sf-head', null, [
      U.el('div.sf-head-text', null, [U.el('div.sf-summary', null, summary)]),
      U.el('div.sf-head-actions', null, [
        U.el('div.sf-filter', null, [U.glyph('search', 'sf-filter-icon'), filter]),
        U.el('button.sf-btn.sf-btn-cols', {
          type: 'button',
          disabled: state.classic,
          'aria-haspopup': 'dialog',
          'aria-expanded': String(!!(SF.menus && SF.menus.isOpen('compose-columns'))),
          onClick: function (e) { C.menus.columns(e.currentTarget); }
        }, [U.glyph('columns'), U.el('span', { text: 'Columns' })]),
        U.el('button.sf-btn', {
          type: 'button',
          disabled: state.classic || !any,
          onClick: function () { S.setAllExpanded(!open); }
        }, open ? 'Fold all' : 'Unfold all'),
        U.el('button.sf-btn.sf-btn-primary', {
          type: 'button',
          disabled: state.classic,
          onClick: function () { C.editor.open(null); }
        }, '+ New stack'),
        U.el('label.sf-classic', { title: 'Show Compose Manager’s own list instead' }, [
          U.el('input', {
            type: 'checkbox',
            checked: state.classic,
            onChange: function (e) { S.setClassic(e.target.checked); }
          }),
          U.el('span', { text: 'Classic view' })
        ])
      ])
    ]);
  }

  function columnHeads(keys) {
    var row = U.el('div.sf-row.sf-row-head', { role: 'row' });
    [''].concat(['Stack'], keys.map(R.columnLabel), ['']).forEach(function (label) {
      row.appendChild(U.el('div.sf-cell', {
        role: 'columnheader',
        'aria-hidden': label ? null : 'true',
        text: label
      }));
    });
    return row;
  }

  /* ---------------------------------------------------------------------
   * The foot: every stack at once
   * ------------------------------------------------------------------- */
  function foot() {
    var S = C.store, A = C.actions;
    var busy = SF.jobs.running();
    var stacks = S.state.stacks;
    var sums = stacks.map(S.summary);
    var notUp = sums.filter(function (s) { return s.total === 0 || s.running < s.total; }).length;
    var up = sums.filter(function (s) { return s.running + s.paused > 0; }).length;
    var updates = sums.filter(function (s) { return s.updates > 0; }).length;

    return U.el('div.sf-cm-foot', { role: 'group', 'aria-label': 'Every stack' }, [
      U.el('button.sf-btn', {
        type: 'button', disabled: busy || !notUp,
        title: 'Up every stack that is not fully running, in start order',
        onClick: function () { A.all('up'); }
      }, [U.glyph('play'), U.el('span', { text: 'Start all' })]),
      U.el('button.sf-btn', {
        type: 'button', disabled: busy || !up,
        title: 'Stop every running stack, last to first',
        onClick: function () { A.all('stop'); }
      }, [U.glyph('stop'), U.el('span', { text: 'Stop all' })]),
      S.plus() ? U.el('button.sf-btn', {
        type: 'button', disabled: busy || !stacks.length,
        onClick: function () { A.checkUpdates(null); }
      }, [U.glyph('search'), U.el('span', { text: 'Check for updates' })]) : null,
      U.el('button.sf-btn', {
        type: 'button', disabled: busy || !stacks.length || (S.plus() && !updates),
        title: S.plus() ? 'Update every stack with an update ready (' + updates + ')' : 'Pull every stack’s images, then bring up what changed',
        onClick: function () { A.updateAll(); }
      }, [U.glyph('download'), U.el('span', { text: 'Update all' })])
    ]);
  }

  /* ---------------------------------------------------------------------
   * Stack row
   * ------------------------------------------------------------------- */
  function stackRow(stack, keys) {
    var S = C.store, K = kit();
    var sum = S.summary(stack);
    var open = S.isExpanded(stack.key);
    var managed = !!stack.managed;

    var row = U.el('div.sf-row.sf-row-folder.sf-row-stack' + (managed ? '' : '.is-outside'), {
      role: 'row',
      'data-stack': stack.key,
      'data-color': stack.color || 'slate'
    });
    if (managed && C.dnd) C.dnd.attach(row, stack.key);
    var cells = {};

    cells.tree = U.el('div.sf-cell.sf-cell-tree', null, [
      managed ? K.grip('stack', stack.key, 'Drag to move ' + stack.name)
              : U.el('span.sf-grip-space', { 'aria-hidden': 'true' }),
      U.el('div.sf-tree-slot', null, [
        K.chevron(open, (open ? 'Fold ' : 'Unfold ') + stack.name, !!S.state.filter,
                  function () { S.toggle(stack.key); })
      ])
    ]);

    var icon = U.el('button.sf-folder-icon', {
      type: 'button',
      'aria-label': 'Commands for ' + stack.name,
      'aria-haspopup': 'dialog',
      onClick: function (e) { C.menus.stack(e.currentTarget, stack, 'left'); }
    }, [R.stackIcon(stack)]);

    var nameButton = U.el('button.sf-folder-name', {
      type: 'button',
      tabindex: '-1',
      onClick: function () { if (!S.state.filter) S.toggle(stack.key); }
    }, stack.name);

    var line1 = U.el('div.sf-folder-line1', null, [
      nameButton,
      open ? null : U.el('span.sf-folder-count', { text: U.plural(sum.total, 'container') }),
      managed ? null : U.el('span.sf-cm-outside', { text: 'Outside Compose Manager' })
    ]);
    var line2 = open
      ? U.el('div.sf-folder-sub', { text: [stack.description, U.plural(sum.total, 'container')].filter(Boolean).join(' · ') })
      : iconStrip(stack, sum.members);

    cells.name = U.el('div.sf-cell.sf-cell-name', null, [
      icon,
      U.el('div.sf-folder-text', null, [line1, line2])
    ]);

    var trouble = [
      sum.errors ? sum.errors + ' exited with an error' : null,
      sum.unhealthy ? sum.unhealthy + ' unhealthy' : null,
      sum.restarting ? sum.restarting + ' restarting' : null
    ].filter(Boolean);
    var stackBusy = S.state.busy['stack:' + stack.key];
    cells.status = U.el('div.sf-cell', null, [
      U.el('div.sf-folder-status' + (stackBusy || sum.busy ? '.is-busy' : (sum.allRunning && !trouble.length ? '.is-all' : '')), {
        text: stackBusy ? stackBusy
          : !sum.total ? 'No containers'
          : sum.running === 0 && sum.paused === 0 ? 'Stopped'
          : sum.running + ' of ' + sum.total + ' running'
      }),
      segmentBar(sum.members),
      trouble.length && !stackBusy ? U.el('div.sf-folder-alert', { text: trouble.join(' · ') }) : null
    ]);

    cells.version = U.el('div.sf-cell', null, [
      !S.plus() || !managed ? U.el('span.sf-muted', { text: '—' })
      : sum.updates ? U.el('span.sf-badge.sf-badge-warn', { text: U.plural(sum.updates, 'update') })
      : U.el('span.sf-muted', { text: 'Up to date' })
    ]);

    var view = S.stackScheduleView(stack);
    cells.schedule = view.any ? K.scheduleChips(view, 'Stack schedule: ')
      : U.el('div.sf-cell.sf-mono.sf-muted', { text: '—' });

    cells.network = sum.network
      ? U.el('div.sf-cell', { title: sum.more ? 'And ' + U.plural(sum.more, 'other network') : null }, [
          U.el('div.sf-net-name', { text: sum.network + (sum.more ? ' +' + sum.more : '') })
        ])
      : U.el('div.sf-cell.sf-mono.sf-muted', { text: '—' });
    cells.cpu = U.el('div.sf-cell.sf-mono.sf-cell-cpu', { text: U.cpu(sum.cpu) });
    cells.memory = U.el('div.sf-cell.sf-mono.sf-cell-mem', { text: U.memory(sum.mem) });

    cells.autostart = managed
      ? U.el('div.sf-cell', null, [
          K.switchControl({
            state: stack.autostart ? 'on' : 'off',
            label: stack.autostart ? 'On' : 'Off',
            ariaLabel: 'Autostart ' + stack.name,
            onToggle: function () { C.actions.setAutostart(stack, !stack.autostart); }
          })
        ])
      : U.el('div.sf-cell.sf-mono.sf-muted', { text: '—', title: 'Not started by Compose Manager' });

    cells.menu = U.el('div.sf-cell.sf-cell-menu', null, [
      K.kebab('Menu for ' + stack.name, function (e) { C.menus.stack(e.currentTarget, stack, 'right'); }, 'dialog')
    ]);

    K.appendCells(row, cells, keys);
    return row;
  }

  /* Every container of the stack, uncapped, as a folder's strip. */
  function iconStrip(stack, members) {
    var strip = U.el('div.sf-strip', { role: 'group', 'aria-label': 'Containers in ' + stack.name });
    members.forEach(function (ct) {
      var status = C.store.status(ct);
      strip.appendChild(U.el('button.sf-strip-btn', {
        type: 'button',
        'aria-label': 'Actions for ' + ct.name + ', ' + status.label,
        'aria-haspopup': 'dialog',
        title: ct.name + ' · ' + status.label,
        onClick: function (e) { C.menus.container(e.currentTarget, ct, 'left'); }
      }, [
        SF.render.containerTile(ct, 'sf-strip-tile'),
        U.el('span.sf-strip-dot.sf-dot-' + dotKind(ct, status), { 'aria-hidden': 'true' })
      ]));
    });
    return strip;
  }

  /* A container that exited with an error shows amber, not grey. */
  function dotKind(ct, status) {
    return status.kind === 'stopped' && C.store.failed(ct) ? 'unhealthy' : status.kind;
  }

  function segmentBar(members) {
    var bar = U.el('div.sf-segments', { 'aria-hidden': 'true' });
    members.forEach(function (ct) {
      var kind = dotKind(ct, C.store.status(ct));
      bar.appendChild(U.el('span.sf-segment.sf-seg-' + kind));
    });
    return bar;
  }

  /* The stack's icon: its own, Compose Manager Plus's icon_url, or a
   * glyph. */
  R.stackIcon = function (stack) {
    var icon = stack.icon || {};
    if (icon.type === 'web' && icon.localFile) {
      return U.el('img.sf-folder-img', {
        src: SF.config.base + '/include/Icons.php?file=' + encodeURIComponent(icon.localFile),
        alt: '', loading: 'lazy', draggable: 'false'
      });
    }
    if (icon.type === 'container') {
      var ct = C.store.container(icon.name);
      if (ct) return SF.render.containerTile(ct, 'sf-folder-img');
    }
    if (icon.type === 'url' && icon.url) {
      return U.el('img.sf-folder-img', {
        src: icon.url, alt: '', loading: 'lazy', draggable: 'false', referrerpolicy: 'no-referrer',
        onError: function (e) {
          if (e.target.parentNode) e.target.parentNode.replaceChild(U.glyph('folder', 'sf-folder-glyph'), e.target);
        }
      });
    }
    return U.glyph(icon.key || 'folder', 'sf-folder-glyph');
  };

  /* ---------------------------------------------------------------------
   * Container row
   * ------------------------------------------------------------------- */
  function containerRow(ct, stack, keys) {
    var S = C.store, K = kit();
    var status = S.status(ct);

    var row = U.el('div.sf-row.sf-row-ct.is-nested', { role: 'row', 'data-container': ct.name });
    var cells = {};

    /* No grip: Compose decides the order inside a stack. */
    cells.tree = U.el('div.sf-cell.sf-cell-tree', null, [
      U.el('span.sf-grip-space', { 'aria-hidden': 'true' }),
      U.el('div.sf-tree-slot', null, [U.el('span.sf-tree', { 'aria-hidden': 'true' })])
    ]);

    cells.name = U.el('div.sf-cell.sf-cell-name', null, [
      U.el('button.sf-ct-icon', {
        type: 'button',
        'aria-label': 'Actions for ' + ct.name + ', ' + status.label,
        'aria-haspopup': 'dialog',
        onClick: function (e) { C.menus.container(e.currentTarget, ct, 'left'); }
      }, [SF.render.containerTile(ct, 'sf-ct-tile')]),
      U.el('div.sf-ct-text', null, [
        U.el('div.sf-ct-line1', null, [U.el('div.sf-ct-name', { text: ct.name })]),
        U.el('div.sf-ct-image', { text: ct.image })
      ])
    ]);

    var detail = S.statusDetail(ct);
    cells.status = K.statusCell(ct, status, detail);

    var plus = S.plus() && stack.managed;
    cells.version = U.el('div.sf-cell', null, [
      ct.version ? U.el('div.sf-version', { text: ct.version, title: ct.version }) : null,
      !plus ? (ct.version ? null : U.el('span.sf-muted', { text: '—' }))
      : S.update(ct) === 1 ? U.el('span.sf-badge.sf-badge-warn', { text: 'Update ready' })
      : U.el('span.sf-muted', { text: 'Up to date' })
    ]);

    var view = S.scheduleView(ct.name);
    cells.schedule = view.any ? K.scheduleChips(view, view.from ? 'Stack schedule: ' : '')
      : U.el('div.sf-cell.sf-mono.sf-muted', { text: '—' });
    cells.network = K.networkCell(ct);
    cells.cpu = U.el('div.sf-cell.sf-mono.sf-cell-cpu', { text: U.cpu(S.cpu(ct)) });
    cells.memory = U.el('div.sf-cell.sf-mono.sf-cell-mem', { text: U.memory(S.mem(ct)) });
    cells.autostart = U.el('div.sf-cell.sf-muted.sf-cm-with', {
      text: stack.managed ? 'With the stack' : '—'
    });

    cells.menu = U.el('div.sf-cell.sf-cell-menu', null, [
      K.kebab('Menu for ' + ct.name, function (e) { C.menus.container(e.currentTarget, ct, 'right'); }, 'dialog')
    ]);

    K.appendCells(row, cells, keys);
    return row;
  }
})(window);

/* simple.folders - dragging a stack to a new place.
 *
 * The Docker tab's gesture (dnd.js), for one kind of row: a stack Compose
 * Manager holds moves among the others. With Plus that is the start order
 * (stack-order.json); with the original, the list's. The row drags with a
 * mouse from anywhere but a control; a finger drags from the grip only, so
 * the page still scrolls. The menu's arrows do the same from the keyboard.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var C = SF.compose = SF.compose || {};
  var D = C.dnd = {};

  var THRESHOLD = 6;
  var drag = null;

  D.active = function () { return drag !== null; };

  D.attach = function (row, key) {
    row.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || SF.jobs.running()) return;
      var onGrip = e.target.closest && e.target.closest('.sf-grip');
      if (e.pointerType === 'touch' && !onGrip) return;
      if (!onGrip && e.target.closest && e.target.closest('.sf-switch, input, select, textarea')) return;
      begin(e, row, key);
    });
    row.addEventListener('click', function (e) {
      if (!row.dataset.sfDragged) return;
      delete row.dataset.sfDragged;
      e.preventDefault();
      e.stopPropagation();
    }, true);
  };

  function begin(e, row, key) {
    var sx = e.clientX, sy = e.clientY, id = e.pointerId, started = false;
    function onMove(ev) {
      if (ev.pointerId !== id) return;
      if (!started) {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < THRESHOLD) return;
        started = true;
        try { row.setPointerCapture(id); } catch (err) {}
        start(row, key);
      }
      move(ev);
      if (ev.cancelable) ev.preventDefault();
    }
    function onUp(ev) {
      if (ev.pointerId !== id) return;
      detach();
      try { row.releasePointerCapture(id); } catch (err) {}
      if (started) finish();
    }
    function onCancel(ev) {
      if (ev.pointerId !== id) return;
      detach();
      if (started) teardown();
    }
    function onKey(ev) { if (ev.key === 'Escape' && drag) { ev.stopPropagation(); detach(); teardown(); } }
    function detach() {
      root.removeEventListener('pointermove', onMove, true);
      root.removeEventListener('pointerup', onUp, true);
      root.removeEventListener('pointercancel', onCancel, true);
      root.removeEventListener('keydown', onKey, true);
    }
    root.addEventListener('pointermove', onMove, true);
    root.addEventListener('pointerup', onUp, true);
    root.addEventListener('pointercancel', onCancel, true);
    root.addEventListener('keydown', onKey, true);
  }

  function start(row, key) {
    var stack = C.store.stack(key);
    drag = { key: key, row: row, at: null };
    drag.ghost = U.el('div.sf-drag-ghost', { 'aria-hidden': 'true' }, [
      U.el('span.sf-drag-ghost-label', { text: stack ? stack.name : key })
    ]);
    drag.line = U.el('div.sf-drop-line', { 'aria-hidden': 'true' });
    U.layer().appendChild(drag.ghost);
    U.layer().appendChild(drag.line);
    row.classList.add('is-dragging');
    row.dataset.sfDragged = '1';
    document.body.classList.add('sf-dragging');
  }

  /* The gap nearest the pointer: before each stack row, or after the last
   * one. Measured on every move: the rows stay put during a drag (the
   * refresh holds off), so this is a short scan. */
  function move(ev) {
    drag.ghost.style.transform = 'translate(' + (ev.clientX + 14) + 'px,' + (ev.clientY + 14) + 'px)';
    var mount = document.getElementById('sfc-root');
    var rows = Array.prototype.slice.call(mount.querySelectorAll('.sf-row-stack:not(.is-outside)'));
    if (!rows.length) return;
    var best = null, dist = Infinity;
    rows.forEach(function (r, i) {
      var y = r.getBoundingClientRect().top;
      var d = Math.abs(y - ev.clientY);
      if (d < dist) { dist = d; best = { at: i, y: y }; }
    });
    /* After the last stack: the bottom of its block (its containers too). */
    var last = rows[rows.length - 1], end = last;
    while (end.nextElementSibling && end.nextElementSibling.classList.contains('sf-row-ct')) end = end.nextElementSibling;
    var bottom = end.getBoundingClientRect().bottom;
    if (Math.abs(bottom - ev.clientY) < dist) best = { at: rows.length, y: bottom };

    drag.at = best.at;
    var box = (mount.querySelector('.sf-card') || mount).getBoundingClientRect();
    drag.line.style.display = 'block';
    drag.line.style.width = box.width + 'px';
    drag.line.style.transform = 'translate(' + (box.left + root.scrollX) + 'px,' + (best.y + root.scrollY) + 'px)';
  }

  function finish() {
    var key = drag.key, at = drag.at;
    teardown();
    if (at === null) return;
    var keys = C.store.state.stacks.map(function (s) { return s.key; });
    var from = keys.indexOf(key);
    if (from < 0) return;
    keys.splice(from, 1);
    keys.splice(at > from ? at - 1 : at, 0, key);
    if (keys.join('\n') === C.store.state.stacks.map(function (s) { return s.key; }).join('\n')) return;
    C.actions.reorder(keys);
  }

  function teardown() {
    if (!drag) return;
    if (drag.ghost.parentNode) drag.ghost.parentNode.removeChild(drag.ghost);
    if (drag.line.parentNode) drag.line.parentNode.removeChild(drag.line);
    drag.row.classList.remove('is-dragging');
    document.body.classList.remove('sf-dragging');
    drag = null;
  }
})(window);
