<?PHP
/* simple.folders - saving a container's or a folder's schedule.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 *   POST action=set       container=<name> schedule=<json>
 *   POST action=setFolder folder=<id>      schedule=<json>
 *   POST action=setStack  stack=<folder>   schedule=<json>   a Compose stack
 *     -> { ok, schedules{}, folderSchedules{}, stackSchedules{} }
 *
 *   schedule: { restart: { days: [1..7], time: "HH:MM" } | null,
 *               off:     { stop: "HH:MM", start: "HH:MM" } | null,
 *               update:  { days: [1..7], time: "HH:MM" } | null,
 *               skip:    [container names]      a folder's or stack's }
 *
 * A schedule with nothing on removes the entry. Every save rewrites the cron
 * lines (lib/Schedules.php). Saving never starts, stops or restarts
 * anything; the schedule does that at its times.
 */

require_once __DIR__.'/lib/Paths.php';
require_once __DIR__.'/lib/Guard.php';

/* Armed before any further include, so a failure inside Unraid's own
 * DockerClient.php is reported as JSON rather than a blank 500. */
sf_install_error_handler();

require_once __DIR__.'/lib/Schedules.php';
require_once __DIR__.'/lib/Store.php';
require_once __DIR__.'/lib/Containers.php';
require_once __DIR__.'/lib/Compose.php';

sf_require_post();

$action = $_POST['action'] ?? '';
if (!in_array($action, ['set', 'setFolder', 'setStack'], true)) sf_fail('Unknown action');

$raw = json_decode((string)($_POST['schedule'] ?? ''), true);
if (!is_array($raw)) sf_fail('The schedule is not valid JSON');

$all = sf_schedules_load();

try {
  if ($action === 'set') {
    $key = sf_clean_container_name((string)($_POST['container'] ?? ''));
    if (!in_array($key, array_column(sf_containers(), 'name'), true)) sf_fail('No such container: '.$key);
    $map = 'containers';
    $clean = sf_schedule_normalise($raw);
  } elseif ($action === 'setFolder') {
    $key = (string)($_POST['folder'] ?? '');
    if (sf_find_folder(sf_store_load(), $key) === null) sf_fail('That folder no longer exists');
    $map = 'folders';
    $clean = sf_schedule_normalise($raw, true);
  } else {
    $key = sf_clean_stack_key((string)($_POST['stack'] ?? ''));
    if (!isset(sf_cm_stacks()[$key])) sf_fail('That stack no longer exists');
    $map = 'stacks';
    $clean = sf_schedule_normalise($raw, true);
  }
} catch (InvalidArgumentException $e) {
  sf_fail($e->getMessage());
}

if ($clean === null) unset($all[$map][$key]); else $all[$map][$key] = $clean;

if (!sf_schedules_save($all)) sf_fail('Could not write '.SF_SCHEDULES, 500);

$all = sf_schedules_load();
sf_ok(['schedules' => (object)$all['containers'], 'folderSchedules' => (object)$all['folders'],
       'stackSchedules' => (object)$all['stacks']]);
