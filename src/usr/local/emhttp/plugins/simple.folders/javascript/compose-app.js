/* simple.folders - the Compose tab's bootstrap.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * As app.js does for the Docker tab: owns the refresh cycle and the one
 * piece of the page it touches, the html.sfc-takeover class that hides
 * Compose Manager's own list (simple.folders.Compose.page).
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var C = SF.compose = SF.compose || {};

  var mount = null;
  var timer = null;

  function setNativeHidden(hidden) {
    document.documentElement.classList.toggle('sfc-takeover', hidden);
  }

  function refresh() {
    return SF.api.stacks()
      .then(function (payload) { C.store.load(payload); })
      .catch(function (err) { C.store.fail(err.message || 'Could not read the stacks'); });
  }

  /* In Unraid's tabbed view the Compose tab is a panel that is hidden while
   * another tab shows; there is nothing to keep fresh then. */
  function shown() {
    return !document.hidden && !!mount && mount.getClientRects().length > 0;
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (!shown() || (SF.jobs && SF.jobs.running()) || (C.dnd && C.dnd.active())) { schedule(ms); return; }
      refresh().then(function () { schedule(ms); });
    }, ms);
  }

  function render() {
    var card = mount.querySelector('.sf-card');
    var scrollLeft = card ? card.scrollLeft : 0;
    var active = document.activeElement;
    var filterFocused = !!(active && mount.contains(active) && active.classList.contains('sf-filter-input'));
    var caret = filterFocused ? [active.selectionStart, active.selectionEnd] : null;

    setNativeHidden(!C.store.state.classic);
    C.render.draw(mount);

    var newCard = mount.querySelector('.sf-card');
    if (newCard && scrollLeft) newCard.scrollLeft = scrollLeft;
    if (filterFocused) {
      var input = mount.querySelector('.sf-filter-input');
      if (input) {
        input.focus();
        try { input.setSelectionRange(caret[0], caret[1]); } catch (e) {}
      }
    }
  }

  function start() {
    mount = document.getElementById('sfc-root');
    if (!mount || mount.getAttribute('data-native') === '0') return;

    C.store.on(render);
    C.store.onLive(function () { C.render.updateLive(mount); });

    /* The Docker tab's app.js loads the sprite and handles Escape when it
     * is on the page; on Compose Manager's own page (its header-menu mode)
     * this does. */
    if (!document.getElementById('sf-root')) {
      if (SF.boot) SF.boot.sprite();
      document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        if (SF.dialog.handleEscape()) { e.stopPropagation(); return; }
        if (SF.menus && SF.menus.close()) e.stopPropagation();
      }, true);
    }

    refresh().then(function () { schedule(5000); });

    /* app.js passes the samples on when the Docker tab is on the page. */
    if (!document.getElementById('sf-root')) {
      SF.api.subscribe('dockerload', function (text) { C.store.applyLive(text); });
    }
  }

  C.refresh = refresh;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})(window);
