<?PHP
/* simple.folders - the Compose tab's page, shared by its two page files.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * simple.folders.Compose.page puts this on the Docker tab, right after
 * Compose Manager's own section (both Docker:2, "c" sorts before "s");
 * simple.folders.ComposeHeader.page puts it on Compose Manager's own page,
 * /Compose, when Compose Manager is set to show there instead (its
 * "header menu" setting). Unraid renders an xmenu page's own content and
 * then the pages whose Menu names it, so either way this follows Compose
 * Manager's markup in the same document.
 *
 * Compose Manager's list is hidden, not removed: Classic view brings it
 * straight back, Compose Manager keeps working underneath (its editor is
 * opened from ours), and if this page fails to draw, a watchdog gives the
 * list back after 8 seconds - the Docker tab's arrangement.
 */
if (!defined('SF_COMPOSE_PAGE')) { http_response_code(404); exit; }

$sfcBase  = '/plugins/simple.folders';
$sfcTheme = $display['theme'] ?? 'black';
require_once __DIR__.'/lib/Compose.php';
$sfcKind = sf_cm_kind();

/* The Docker tab's page loads the shared modules when it is on the same
 * page; on /Compose it is not. */
$sfcShared = empty($GLOBALS['sfSharedLoaded']);
$GLOBALS['sfSharedLoaded'] = true;
?>
<?php if ($sfcShared): ?>
<link rel="stylesheet" href="<?=autov("$sfcBase/styles/tokens.css", true)?>">
<link rel="stylesheet" href="<?=autov("$sfcBase/styles/table.css", true)?>">
<link rel="stylesheet" href="<?=autov("$sfcBase/styles/menus.css", true)?>">
<link rel="stylesheet" href="<?=autov("$sfcBase/styles/editor.css", true)?>">
<link rel="stylesheet" href="<?=autov("$sfcBase/styles/schedule.css", true)?>">
<?php endif; ?>
<link rel="stylesheet" href="<?=autov("$sfcBase/styles/compose.css", true)?>">

<style>
  html.sfc-takeover .sfc-native { display: none !important; }
</style>

<div id="sfc-root"
     class="sf-root unapi"
     data-theme="<?=htmlspecialchars($sfcTheme)?>"
     data-cm="<?=htmlspecialchars($sfcKind)?>"
     hidden></div>

<script>
(function () {
  var html = document.documentElement;
  var root = document.getElementById('sfc-root');

  /* Compose Manager's list and its button row, marked so the class above
   * can hide them. Plus's table has an id; the original's does not, so it
   * is known by its Auto Start column and its Add New Stack button. */
  var native = [];
  var table = document.getElementById('compose_stacks');
  if (table) {
    native.push(table.closest('.TableContainer') || table);
    var all = document.getElementById('startAllBtn');
    if (all && all.closest('.tipsterallowed')) native.push(all.closest('.tipsterallowed'));
  } else {
    Array.prototype.forEach.call(document.querySelectorAll('table.tablesorter'), function (t) {
      if (/Auto Start/.test(t.tHead ? t.tHead.textContent : '') && /Commands/.test(t.tHead.textContent)) native.push(t);
    });
    /* Its button row's <span> is never closed, so what follows - this
     * page included - ends up inside it: hide the button, not the row. */
    var add = document.querySelector('input[onclick^="addStack"]');
    if (add) native.push(add);
  }
  native = native.filter(function (n) { return !n.contains(root); });
  native.forEach(function (n) { n.classList.add('sfc-native'); });
  /* Not found means Compose Manager's markup changed: leave its list as it
   * is and draw nothing over it (compose-app.js). */
  root.setAttribute('data-native', native.length ? '1' : '0');

  /* Unraid's tabbed view puts a page with no Title outside every panel:
   * move this into the one that holds Compose Manager's list. */
  var panel = native[0] && native[0].closest('[role="tabpanel"]');
  if (panel && !panel.contains(root)) panel.appendChild(root);

  try {
    if (localStorage.getItem('simple.folders:compose-classic') === 'true') return;
  } catch (e) { /* blocked storage: carry on */ }
  if (!native.length) return;

  html.classList.add('sfc-takeover');
  window.setTimeout(function () {
    if (!root || root.hidden || !root.firstChild) {
      html.classList.remove('sfc-takeover');
      if (window.console) console.warn('simple.folders did not draw the Compose tab; restored Compose Manager\'s list');
    }
  }, 8000);
})();
</script>

<?php if ($sfcShared): ?>
<script>
window.SimpleFolders = window.SimpleFolders || {};
window.SimpleFolders.config = window.SimpleFolders.config || {
  base:   <?=json_encode($sfcBase)?>,
  theme:  <?=json_encode($sfcTheme)?>,
  sprite: <?=json_encode(autov("$sfcBase/images/glyphs.svg", true))?>,
  nchan:  window.SimpleFolders.nchanTransport || 'websocket'
};
</script>
<?php
  foreach (['util','api','store','render','menus','dialog','jobs','schedule','app'] as $sfcJs):
?>
<script defer src="<?=autov("$sfcBase/javascript/$sfcJs.js", true)?>"></script>
<?php
  endforeach;
endif;
foreach (['compose-store','compose-render','compose-menus','compose-actions','compose-editor','compose-app'] as $sfcJs):
?>
<script defer src="<?=autov("$sfcBase/javascript/$sfcJs.js", true)?>"></script>
<?php endforeach; ?>
