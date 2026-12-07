/* simple.folders - modal dialogs.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * One modal shell, used by the confirmations (DESIGN_SPEC.md 8) and by the
 * folder editor (spec 9). Unlike the prototype it traps focus, which spec 14
 * calls for in the real build.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var D = SF.dialog = {};

  var stack = [];

  /* ---------------------------------------------------------------------
   * The shell
   *
   *   open({ title, body, footer, width, onClose, lead, sub, sheet })  ->  { close, node }
   *
   * lead sits before the title (the schedule's container tile) and sub
   * under it (that container's state). sheet makes it a panel from the
   * bottom of a phone's screen (SHEET below), which a swipe down closes.
   * ------------------------------------------------------------------- */
  var SHEET = '(max-width: 560px)';

  D.open = function (opts) {
    var previous = document.activeElement;

    var title = U.el('h3.sf-dialog-title', { text: opts.title, id: 'sf-dialog-title-' + stack.length });

    var head = U.el('div.sf-dialog-head', null, [
      opts.lead || null,
      opts.lead || opts.sub ? U.el('div.sf-dialog-heading', null, [title, opts.sub || null]) : title,
      U.el('button.sf-dialog-x', {
        type: 'button', 'aria-label': 'Close',
        onClick: function () { entry.close(); }
      }, '×')
    ]);

    var dialog = U.el('div.sf-dialog' + (opts.sheet ? '.sf-dialog-sheet' : ''), {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': title.id,
      style: { 'max-width': (opts.width || 'var(--sf-confirm-max)') }
    }, [
      opts.sheet ? U.el('div.sf-sheet-grab', { 'aria-hidden': 'true' }) : null,
      head,
      opts.body,
      opts.footer
    ]);
    if (opts.sheet) swipeToClose(dialog, function () { entry.close(); });

    var scrim = U.el('div.sf-scrim' + (opts.sheet ? '.sf-scrim-sheet' : ''), {
      onMousedown: function (e) { if (e.target === scrim) entry.close(); }
    }, [dialog]);

    var entry = {
      node: scrim,
      dialog: dialog,
      close: function () {
        var i = stack.indexOf(entry);
        if (i === -1) return;
        stack.splice(i, 1);

        document.removeEventListener('keydown', onKey, true);
        if (scrim.parentNode) scrim.parentNode.removeChild(scrim);
        if (!stack.length) document.body.style.removeProperty('overflow');

        if (previous && document.contains(previous)) previous.focus();
        if (opts.onClose) opts.onClose();
      }
    };

    /* Tab must not escape to the page behind the scrim. */
    function onKey(e) {
      if (e.key !== 'Tab') return;
      if (stack[stack.length - 1] !== entry) return;

      var items = focusable(dialog);
      if (!items.length) return;

      var first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }

    U.layer().appendChild(scrim);
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey, true);
    stack.push(entry);

    var initial = dialog.querySelector('[data-autofocus]') || focusable(dialog)[0];
    if (initial) initial.focus();

    return entry;
  };

  /* A sheet follows a finger dragging its handle or header down, and
   * closes past a third of its height or on a quick flick; otherwise it
   * springs back. Only while it is a sheet. */
  function swipeToClose(dialog, close) {
    var start = null, dy = 0, at = 0;
    dialog.addEventListener('pointerdown', function (e) {
      if (!root.matchMedia || !root.matchMedia(SHEET).matches) return;
      if (!e.target.closest('.sf-sheet-grab, .sf-dialog-head') || e.target.closest('button')) return;
      start = e.clientY; dy = 0; at = e.timeStamp;
      dialog.setPointerCapture(e.pointerId);
      dialog.classList.add('is-dragging');
    });
    dialog.addEventListener('pointermove', function (e) {
      if (start === null) return;
      dy = Math.max(0, e.clientY - start);
      dialog.style.transform = 'translateY(' + dy + 'px)';
    });
    function end(e) {
      if (start === null) return;
      var flick = dy > 40 && dy / Math.max(1, e.timeStamp - at) > 0.6;
      start = null;
      dialog.classList.remove('is-dragging');
      if (e.type === 'pointerup' && (dy > dialog.offsetHeight / 3 || flick)) { close(); return; }
      dialog.style.transform = '';
    }
    dialog.addEventListener('pointerup', end);
    dialog.addEventListener('pointercancel', end);
  }

  function focusable(node) {
    return Array.prototype.filter.call(
      node.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      function (el) { return !el.disabled && el.offsetParent !== null; }
    );
  }

  /* Escape closes the topmost dialog; app.js routes the key here first so a
   * dialog opened from a menu closes before the menu does. */
  D.handleEscape = function () {
    if (!stack.length) return false;
    stack[stack.length - 1].close();
    return true;
  };

  D.isOpen = function () { return stack.length > 0; };

  /* ---------------------------------------------------------------------
   * Confirmation (spec 8)
   * ------------------------------------------------------------------- */
  D.confirm = function (opts) {
    var body = U.el('div.sf-dialog-body', null, [
      U.el('p.sf-dialog-text', { text: opts.body })
    ]);

    /* Force update lists each member and whether it has an update waiting,
     * so the scope of the action is visible before confirming. */
    if (opts.list && opts.list.length) {
      var list = U.el('ul.sf-confirm-list');
      opts.list.forEach(function (item) {
        list.appendChild(U.el('li.sf-confirm-row', null, [
          U.el('span.sf-confirm-name', { text: item.text }),
          U.el('span.sf-confirm-note' + (item.tone ? '.sf-note-' + item.tone : ''), { text: item.note })
        ]));
      });
      body.appendChild(list);
    }

    var entry;
    var footer = U.el('div.sf-dialog-foot', null, [
      U.el('span.sf-foot-spacer'),
      U.el('button.sf-btn', { type: 'button', onClick: function () { entry.close(); } }, 'Cancel'),
      U.el('button.sf-btn.sf-btn-' + (opts.tone || 'primary'), {
        type: 'button',
        'data-autofocus': '',
        onClick: function () { entry.close(); opts.onConfirm(); }
      }, opts.confirmText || 'Confirm')
    ]);

    entry = D.open({ title: opts.title, body: body, footer: footer });
    return entry;
  };
})(window);
