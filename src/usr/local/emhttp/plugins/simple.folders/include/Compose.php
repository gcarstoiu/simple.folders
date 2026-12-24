<?PHP
/* simple.folders - what the Compose tab writes or runs on the server.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 *   POST action=look  stack=<folder> look=<json>   colour, icon, and with
 *                                                  the original its WebUI
 *   POST action=order stacks=<folder,folder,...>   the original's list order
 *   POST action=forget stack=<folder>              after a delete: its look,
 *                                                  place and schedule go
 *   POST action=run   stack=<folder> command=up|stop|down|update
 *                                                  the original only
 *     -> { ok, job }
 *   GET  ?job=<id>    -> { ok, state: running|done, exitCode, output }
 *
 * Everything else the tab does goes to Compose Manager's own endpoints from
 * the page: its files, its settings, and with Plus its commands
 * (compose-actions.js). See lib/Compose.php for why the original's
 * commands run from here.
 */

require_once __DIR__.'/lib/Paths.php';
require_once __DIR__.'/lib/Guard.php';

sf_install_error_handler();

require_once __DIR__.'/lib/Compose.php';

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'GET') {
  try {
    sf_ok(sf_cm_job_state((string)($_GET['job'] ?? '')));
  } catch (InvalidArgumentException $e) {
    sf_fail($e->getMessage(), 404);
  }
}

sf_require_post();

$kind = sf_cm_kind();
if ($kind === '') sf_fail('Compose Manager is not installed');
$action = (string)($_POST['action'] ?? '');

/* A stack Compose Manager holds, by its folder. */
function sf_cm_stack_arg(string $kind): array {
  try {
    $key = sf_clean_stack_key((string)($_POST['stack'] ?? ''));
  } catch (InvalidArgumentException $e) {
    sf_fail($e->getMessage());
  }
  $stacks = sf_cm_stacks($kind);
  if (!isset($stacks[$key])) sf_fail('That stack no longer exists');
  return $stacks[$key];
}

switch ($action) {
  case 'look':
    $stack = sf_cm_stack_arg($kind);
    $raw = json_decode((string)($_POST['look'] ?? ''), true);
    if (!is_array($raw)) sf_fail('The look is not valid JSON');
    $looks = sf_stack_looks_load();
    $looks['stacks'][$stack['key']] = sf_stack_look_clean($raw);
    if (!sf_stack_looks_save($looks)) sf_fail('Could not write '.SF_STACKS, 500);
    sf_ok();

  case 'order':
    if ($kind !== 'original') sf_fail('Compose Manager Plus keeps its own order');
    $keys = array_values(array_filter(array_map('trim', explode(',', (string)($_POST['stacks'] ?? ''))), 'strlen'));
    $looks = sf_stack_looks_load();
    $looks['order'] = array_values(array_intersect($keys, array_keys(sf_cm_stacks($kind))));
    if (!sf_stack_looks_save($looks)) sf_fail('Could not write '.SF_STACKS, 500);
    sf_ok();

  case 'forget':
    /* After Compose Manager deleted a stack: its look and its place go. */
    try { $key = sf_clean_stack_key((string)($_POST['stack'] ?? '')); } catch (InvalidArgumentException $e) { sf_fail($e->getMessage()); }
    $looks = sf_stack_looks_load();
    unset($looks['stacks'][$key]);
    $looks['order'] = array_values(array_diff($looks['order'], [$key]));
    if (!sf_stack_looks_save($looks)) sf_fail('Could not write '.SF_STACKS, 500);
    require_once __DIR__.'/lib/Schedules.php';
    $all = sf_schedules_load();
    if (isset($all['stacks'][$key])) {
      unset($all['stacks'][$key]);
      if (!sf_schedules_save($all)) sf_fail('Could not write '.SF_SCHEDULES, 500);
    }
    sf_ok();

  case 'run':
    if ($kind !== 'original') sf_fail('Compose Manager Plus runs its own commands');
    $stack = sf_cm_stack_arg($kind);
    try {
      sf_ok(['job' => sf_cm_job_start($stack, (string)($_POST['command'] ?? ''))]);
    } catch (InvalidArgumentException | RuntimeException $e) {
      sf_fail($e->getMessage());
    }
}

sf_fail('Unknown action');
