/* simple.folders - bootstrap.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Wires the modules together, owns the refresh cycle, and manages the one
 * piece of the host page this plugin touches: hiding Unraid's own table.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;

  var mount = null;
  var refreshTimer = null;
  var spriteLoaded = false;

  /* Unraid's table and its button row are hidden by the html.sf-takeover
   * class, which the page sets inline before anything paints - see the note
   * in simple.folders.Docker.page. Toggling the same class here keeps one
   * mechanism in charge; the stock markup is never modified, so Classic view
   * and uninstalling both leave it exactly as it was. */
  function setNativeHidden(hidden) {
    document.documentElement.classList.toggle('sf-takeover', hidden);
  }

  /* The glyph sprite is fetched once and inlined, so <use href="#sf-g-..">
   * resolves without a same-document reference per icon. */
  function loadSprite() {
    if (spriteLoaded) return Promise.resolve();
    spriteLoaded = true;
    return fetch(SF.config.sprite || SF.config.base + '/images/glyphs.svg', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (svg) {
        if (!svg) return;
        var holder = document.createElement('div');
        holder.style.display = 'none';
        holder.setAttribute('aria-hidden', 'true');
        holder.innerHTML = svg;
        document.body.appendChild(holder);
      })
      .catch(function () { /* icons fall back to empty tiles; the page works */ });
  }

  function refresh() {
    return SF.api.data()
      .then(function (payload) { SF.store.load(payload); })
      .catch(function (err) { SF.store.fail(err.message || 'Could not read the container list'); });
  }

  /* Poll while the tab is visible. Unraid's own page does the same; a hidden
   * tab must not keep the server busy. */
  function scheduleRefresh(ms) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () {
      if (document.hidden) { scheduleRefresh(ms); return; }
      /* A running job drives its own updates; stay out of its way. And a
       * redraw mid-drag would pull the rows out from under the pointer. */
      if (SF.jobs && SF.jobs.running()) { scheduleRefresh(ms); return; }
      if (SF.dnd && SF.dnd.active()) { scheduleRefresh(ms); return; }
      refresh().then(function () { scheduleRefresh(ms); });
    }, ms);
  }

  /* A redraw replaces the whole table, which loses two things the viewer
   * cares about: how far the card is scrolled sideways (the table is wider
   * than a phone, so this is the only way to read the right-hand columns)
   * and the caret in the filter box. Both are captured and restored around
   * the redraw. Live CPU/memory updates avoid the redraw entirely - see
   * render.updateLive(). */
  function render() {
    var card = mount.querySelector('.sf-card');
    var scrollLeft = card ? card.scrollLeft : 0;

    var active = document.activeElement;
    var filterFocused = !!(active && active.classList
      && active.classList.contains('sf-filter-input'));
    var caret = filterFocused ? [active.selectionStart, active.selectionEnd] : null;

    setNativeHidden(!SF.store.state.classic);
    SF.render.draw(mount);

    var newCard = mount.querySelector('.sf-card');
    if (newCard && scrollLeft) newCard.scrollLeft = scrollLeft;

    if (filterFocused) {
      var input = mount.querySelector('.sf-filter-input');
      if (input) {
        input.focus();
        /* setSelectionRange throws on input types that do not support it. */
        try { input.setSelectionRange(caret[0], caret[1]); } catch (e) {}
      }
    }
  }

  function start() {
    mount = document.getElementById('sf-root');
    if (!mount) return;

    SF.store.on(render);

    /* Escape closes the topmost menu or dialog, innermost first (spec 14). */
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (SF.dialog.handleEscape()) { e.stopPropagation(); return; }
      if (SF.menus && SF.menus.close()) e.stopPropagation();
    }, true);

    loadSprite().then(refresh).then(function () { scheduleRefresh(5000); });

    /* Live CPU and memory. The channel republishes about once a second;
     * if nchan is unavailable those two columns simply stay empty.
     * These updates patch the existing cells rather than redrawing. */
    SF.store.onLive(function () { SF.render.updateLive(mount); });
    /* One subscription for the page: the Compose tab, when it is here too,
     * reads the same samples. */
    SF.api.subscribe('dockerload', function (text) {
      SF.store.applyLive(text);
      if (SF.compose && SF.compose.store) SF.compose.store.applyLive(text);
    });

    /* Unraid reloads its own table on its own schedule. When it does, our
     * view may be stale - pick up the change without waiting for the poll. */
    if (root.jQuery) {
      root.jQuery(document).on('simple.folders:loadlist', function () {
        if ((!SF.jobs || !SF.jobs.running()) && (!SF.dnd || !SF.dnd.active())) refresh();
      });
    }
  }

  SF.refresh = refresh;

  /* For the Compose tab on a page without this one (compose-app.js). */
  SF.boot = { sprite: loadSprite };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  void U;
})(window);
