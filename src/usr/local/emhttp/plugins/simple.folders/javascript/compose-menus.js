/* simple.folders - the Compose tab's popovers.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Built from the Docker tab's popover parts (menus.js, SF.menus.kit), so
 * both tabs have one popover open at a time, the same keys and the same
 * look:
 *
 *   stack      header with where its files are, an update banner (Plus),
 *              Up / Stop / Restart / Update in fixed slots, Check for
 *              updates (Plus), Edit stack…, Schedule…, Logs, its place in
 *              the start order (Plus), its WebUIs, and Down… and Delete
 *              stack… in the footer. A stack Compose Manager does not hold
 *              gets Start / Stop / Restart and Logs only.
 *   container  the Docker tab's, less what belongs to the stack: no folder
 *              chips, no Force update or Remove (Compose would put it
 *              back); Edit opens the stack's editor.
 *
 * On a phone each opens as a sheet from the bottom of the screen.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var C = SF.compose = SF.compose || {};
  var M = C.menus = {};

  var PHONE = '(max-width: 560px)';

  function K() { return SF.menus.kit; }

  /* A popover, or on a phone a sheet over a scrim. */
  function present(trigger, align, pop, kind) {
    var sheet = !!(root.matchMedia && root.matchMedia(PHONE).matches);
    var scrim = null;
    if (sheet) {
      pop.classList.add('sf-cm-sheet');
      pop.insertBefore(U.el('div.sf-sheet-grab', { 'aria-hidden': 'true' }), pop.firstChild);
      scrim = U.el('div.sf-cm-scrim', { 'aria-hidden': 'true' });
      U.layer().appendChild(scrim);
    }
    K().mount(trigger, align, pop, kind);
    if (sheet) {
      pop.style.top = '';
      pop.style.left = '';
      /* The scrim goes when the sheet does, however it closes. */
      var watch = new MutationObserver(function () {
        if (!pop.parentNode) { watch.disconnect(); if (scrim.parentNode) scrim.parentNode.removeChild(scrim); }
      });
      watch.observe(pop.parentNode, { childList: true });
    }
    K().focusFirst(pop);
    return pop;
  }

  function stateText(sum) {
    if (!sum.total) return 'no containers';
    if (sum.running === 0 && sum.paused === 0) return 'stopped';
    return sum.running + ' of ' + sum.total + ' running';
  }

  /* ---------------------------------------------------------------------
   * Stack
   * ------------------------------------------------------------------- */
  M.stack = function (trigger, stack, align) {
    var S = C.store, A = C.actions, kit = K();
    var sum = S.summary(stack);
    var busy = SF.jobs.running();
    var managed = !!stack.managed;
    var up = sum.running + sum.paused;
    var notUp = sum.total - sum.running;

    var pop = U.el('div.sf-menu.sf-fm.sf-cm-pop', { role: 'dialog', 'aria-label': 'Commands for ' + stack.name });

    var segments = U.el('span.sf-fm-segs', { 'aria-hidden': 'true' });
    sum.members.forEach(function (ct) {
      segments.appendChild(U.el('span.sf-fm-seg.sf-seg-' + (S.failed(ct) && ct.state !== 'running' ? 'unhealthy' : S.status(ct).kind)));
    });
    pop.appendChild(U.el('div.sf-ctm-head', null, [
      U.el('span.sf-fm-tile', { 'data-color': stack.color || 'slate', 'aria-hidden': 'true' }, [C.render.stackIcon(stack)]),
      U.el('div.sf-ctm-title', null, [
        U.el('div.sf-ctm-name', { text: stack.name }),
        U.el('div.sf-ctm-image', {
          text: managed ? stack.where : 'no Compose Manager files',
          title: managed ? stack.path : null
        })
      ]),
      U.el('span.sf-ctm-state', null, [segments, stateText(sum)])
    ]));

    if (busy) pop.appendChild(kit.busyNote());

    if (managed && S.plus() && sum.updates) {
      pop.appendChild(U.el('div.sf-ctm-update', { 'data-sf-group': '' }, [
        U.glyph('download', 'sf-ctm-ico'),
        U.el('span.sf-ctm-update-text', { text: U.plural(sum.updates, 'update') + ' ready' }),
        U.el('button.sf-ctm-go', {
          type: 'button', disabled: busy,
          onClick: kit.act(function () { A.run(stack, 'update'); })
        }, 'Update')
      ]));
    }

    /* Fixed slots, each with the number it acts on. */
    var slots = managed ? [
      { glyph: 'play', text: 'Up', run: 'up', off: sum.total > 0 && notUp === 0,
        count: sum.total && !notUp ? 'all up' : (sum.total ? notUp + ' not up' : 'creates it') },
      { glyph: 'stop', text: 'Stop', run: 'stop', off: !up, count: up ? up + ' up' : 'none up' },
      { glyph: 'restart', text: 'Restart', run: 'restart', off: !up, count: up ? up + ' up' : 'none up' },
      { glyph: 'download', text: 'Update', run: 'update', off: false, count: 'pull, then up' }
    ] : [
      { glyph: 'play', text: 'Start', run: 'start', off: sum.stopped === 0, count: sum.stopped ? sum.stopped + ' stopped' : 'all up' },
      { glyph: 'stop', text: 'Stop', run: 'stop', off: !up, count: up ? up + ' up' : 'none up' },
      { glyph: 'restart', text: 'Restart', run: 'restart', off: !sum.running, count: sum.running + ' running' }
    ];
    var strip = U.el('div.sf-ctm-strip' + (managed ? '' : '.sf-cm-three'), {
      role: 'toolbar', 'aria-label': 'Run ' + stack.name, 'data-sf-group': ''
    });
    slots.forEach(function (slot) {
      strip.appendChild(U.el('button.sf-ctm-act.sf-fm-act', {
        type: 'button',
        'aria-label': slot.text + ', ' + slot.count,
        disabled: busy || slot.off,
        onClick: kit.act(function () { managed ? A.run(stack, slot.run) : A.outside(stack, slot.run); })
      }, [
        U.glyph(slot.glyph, 'sf-ctm-ico'),
        U.el('span.sf-fm-act-label', { text: slot.text }),
        U.el('span.sf-fm-count', { text: slot.count })
      ]));
    });
    pop.appendChild(strip);

    if (!managed) {
      pop.appendChild(U.el('p.sf-cm-ronote', {
        text: 'Started outside Compose Manager, so there are no files to run: Up, Update, Edit and Schedule are not offered.'
      }));
    }

    var list = U.el('div.sf-ctm-list', { 'data-sf-group': '' });
    if (managed && S.plus()) {
      list.appendChild(kit.listRow('search', 'Check for updates', busy, function () { A.checkUpdates(stack); }));
    }
    if (managed) {
      list.appendChild(kit.listRow('edit', 'Edit stack…', false, function () { C.editor.open(stack); }));
      list.appendChild(kit.hinted(kit.listRow('clock', 'Schedule…', false, function () { C.schedule(stack); }),
                                  S.stackScheduleView(stack).hint));
    }
    list.appendChild(kit.listRow('logs', 'Logs', !sum.total, function () { A.logs(stack); }));
    pop.appendChild(list);

    /* Plus starts stacks in this order; the original starts them all at
     * once, so there is no place to show. */
    if (managed && S.plus()) {
      var stacks = S.state.stacks;
      var index = stacks.indexOf(stack);
      pop.appendChild(U.el('div.sf-fm-pos', { role: 'group', 'aria-label': 'Start order', 'data-sf-group': '' }, [
        U.glyph('order', 'sf-ctm-ico'),
        U.el('span.sf-fm-pos-label', { text: 'Starts' }),
        U.el('span.sf-fm-pos-value', { text: kit.ordinal(index + 1) + ' of ' + stacks.length }),
        U.el('button.sf-fm-move', {
          type: 'button',
          'aria-label': 'Start ' + stack.name + ' earlier', title: 'Start earlier',
          disabled: index <= 0,
          onClick: kit.act(function () { A.move(stack, -1); })
        }, [U.glyph('up', 'sf-ctm-ico')]),
        U.el('button.sf-fm-move', {
          type: 'button',
          'aria-label': 'Start ' + stack.name + ' later', title: 'Start later',
          disabled: index < 0 || index >= stacks.length - 1,
          onClick: kit.act(function () { A.move(stack, 1); })
        }, [U.glyph('down', 'sf-ctm-ico')])
      ]));
    }

    /* One chip per WebUI: the stack's own, then each container's; only a
     * running one opens. */
    var webs = [];
    if (stack.webui) webs.push({ name: stack.name, url: stack.webui, on: sum.running > 0, ct: null });
    sum.members.forEach(function (ct) {
      if (ct.webui) webs.push({ name: ct.name, url: ct.webui, on: ct.state === 'running', ct: ct });
    });
    if (webs.length) {
      var chips = U.el('div.sf-ctm-chips', { role: 'group', 'aria-label': 'WebUIs in ' + stack.name, 'data-sf-group': '' });
      webs.forEach(function (w) {
        chips.appendChild(U.el('button.sf-ctm-chip.sf-fm-web-chip', {
          type: 'button',
          disabled: !w.on,
          title: w.on ? w.url : 'Not running',
          onClick: kit.act(function () { root.open(w.url, '_blank', 'noopener'); })
        }, [
          w.ct ? SF.render.containerTile(w.ct, 'sf-fm-ctile')
               : U.el('span.sf-fm-ctile.sf-cm-stile', { 'data-color': stack.color || 'slate' }, [C.render.stackIcon(stack)]),
          U.el('span.sf-ctm-chip-name', { text: w.name }),
          U.glyph('webui', 'sf-fm-ext')
        ]));
      });
      pop.appendChild(U.el('div.sf-fm-web', null, [
        U.el('div.sf-fm-web-head', null, [
          U.el('span.sf-menu-sub', { text: 'WebUI' }),
          U.el('span.sf-menu-hint', { text: 'one tab per tap' })
        ]),
        chips
      ]));
    }

    if (managed) {
      pop.appendChild(U.el('div.sf-ctm-foot', { 'data-sf-group': '' }, [
        U.el('button.sf-ctm-risk.sf-ctm-warn', {
          type: 'button', disabled: busy || !sum.total,
          onClick: kit.act(function () { A.confirmDown(stack); })
        }, [U.glyph('down', 'sf-ctm-ico'), 'Down…']),
        U.el('button.sf-ctm-risk.sf-ctm-danger', {
          type: 'button', disabled: busy,
          onClick: kit.act(function () { C.editor.confirmDelete(stack); })
        }, [U.glyph('remove', 'sf-ctm-ico'), 'Delete stack…'])
      ]));
    }

    return present(trigger, align, pop);
  };

  /* ---------------------------------------------------------------------
   * Container
   * ------------------------------------------------------------------- */
  M.container = function (trigger, ct, align) {
    var S = C.store, kit = K();
    var busy = SF.jobs.running();
    var stack = S.stackOf(ct.name);
    var status = S.status(ct);
    var running = ct.state === 'running';
    var paused = ct.state === 'paused';
    var name = ct.name;

    var pop = U.el('div.sf-menu.sf-ctm.sf-cm-pop', { role: 'dialog', 'aria-label': 'Actions for ' + name });

    pop.appendChild(U.el('div.sf-ctm-head', null, [
      SF.render.containerTile(ct, 'sf-ctm-tile'),
      U.el('div.sf-ctm-title', null, [
        U.el('div.sf-ctm-name', { text: name }),
        U.el('div.sf-ctm-image', { text: ct.image })
      ]),
      U.el('span.sf-ctm-state', null, [
        U.el('span.sf-dot.sf-dot-' + status.kind, { 'aria-hidden': 'true' }),
        status.label
      ])
    ]));

    if (busy) pop.appendChild(kit.busyNote());

    /* An update comes with the stack's: pull, then up, which recreates only
     * what changed. */
    if (stack && stack.managed && S.update(ct) === 1) {
      pop.appendChild(U.el('div.sf-ctm-update', { 'data-sf-group': '' }, [
        U.glyph('download', 'sf-ctm-ico'),
        U.el('span.sf-ctm-update-text', { text: 'Update ready' }),
        U.el('button.sf-ctm-go', {
          type: 'button', disabled: busy,
          onClick: kit.act(function () { C.actions.run(stack, 'update'); })
        }, 'Update ' + stack.name)
      ]));
    }

    var slots = [
      running || paused ? { glyph: 'stop', text: 'Stop', run: 'stop' } : { glyph: 'play', text: 'Start', run: 'start' },
      { glyph: 'restart', text: 'Restart', run: 'restart', off: !running },
      paused ? { glyph: 'resume', text: 'Resume', run: 'resume' } : { glyph: 'pause', text: 'Pause', run: 'pause', off: !running },
      { glyph: 'webui', text: 'WebUI', off: !(running && ct.webui), webui: true }
    ];
    var strip = U.el('div.sf-ctm-strip', { role: 'toolbar', 'aria-label': 'Run ' + name, 'data-sf-group': '' });
    slots.forEach(function (slot) {
      strip.appendChild(U.el('button.sf-ctm-act', {
        type: 'button',
        disabled: slot.off || (!!slot.run && busy),
        title: slot.webui && !ct.webui ? 'No WebUI' : null,
        onClick: kit.act(function () {
          if (slot.webui) root.open(ct.webui, '_blank', 'noopener');
          else C.actions.one(ct, slot.run);
        })
      }, [U.glyph(slot.glyph, 'sf-ctm-ico'), U.el('span', { text: slot.text })]));
    });
    pop.appendChild(strip);

    var list = U.el('div.sf-ctm-list', { 'data-sf-group': '' });
    if (typeof root.openTerminal === 'function') {
      list.appendChild(kit.listRow('console', 'Console', !running, function () { root.openTerminal('docker', name, ct.shell || 'sh'); }));
      list.appendChild(kit.listRow('logs', 'Logs', false, function () { root.openTerminal('docker', name, '.log'); }));
    }
    if (stack && stack.managed) {
      list.appendChild(kit.listRow('edit', 'Edit stack…', false, function () { C.editor.open(stack, { service: ct.service }); }));
    }
    list.appendChild(kit.hinted(kit.listRow('clock', 'Schedule…', false, function () { C.scheduleContainer(ct); }),
                                S.scheduleView(name).hint));
    var links = [
      ct.project ? kit.linkRow('project', 'Project page', ct.project) : null,
      ct.support ? kit.linkRow('support', 'Support', ct.support) : null
    ].filter(Boolean);
    if (links.length) list.appendChild(U.el('div.sf-menu-divider', { role: 'separator' }));
    links.forEach(function (row) { list.appendChild(row); });
    pop.appendChild(list);

    pop.appendChild(kit.details(ct));

    if (stack) {
      pop.appendChild(U.el('div.sf-ctm-folder', null, [
        U.el('div.sf-menu-sub', { text: 'Stack' }),
        U.el('div.sf-cm-instack', null, [
          U.el('span.sf-ctm-ftile', { 'data-color': stack.color || 'slate', 'aria-hidden': 'true' }, [C.render.stackIcon(stack)]),
          U.el('span', { text: stack.name + (ct.service ? ' · service ' + ct.service : '') })
        ])
      ]));
    }

    return present(trigger, align, pop);
  };

  /* ---------------------------------------------------------------------
   * Columns: the Docker tab's list, with this tab's columns
   * ------------------------------------------------------------------- */
  M.columns = function (trigger) {
    return SF.menus.columns(trigger, {
      kind: 'compose-columns', first: 'Stack',
      store: function () { return C.store; },
      label: function (key) { return C.render.columnLabel(key); }
    });
  };
})(window);
