<?PHP
/* simple.folders - saving a container's schedule.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 *   POST action=set container=<name> schedule=<json>   -> { ok, schedules{} }
 *
 *   schedule: { restart: { days: [1..7], time: "HH:MM" } | null,
 *               off:     { stop: "HH:MM", start: "HH:MM" } | null,
 *               update:  true | false }
 *
 * A schedule with nothing on removes the container's entry. Every save
 * rewrites the cron lines (lib/Schedules.php). Saving never starts, stops or
 * restarts anything; the schedule does that at its times.
 */

require_once __DIR__.'/lib/Paths.php';
require_once __DIR__.'/lib/Guard.php';

/* Armed before any further include, so a failure inside Unraid's own
 * DockerClient.php is reported as JSON rather than a blank 500. */
sf_install_error_handler();

require_once __DIR__.'/lib/Schedules.php';
require_once __DIR__.'/lib/Containers.php';

sf_require_post();

if (($_POST['action'] ?? '') !== 'set') sf_fail('Unknown action');

try {
  $name = sf_clean_container_name((string)($_POST['container'] ?? ''));
} catch (InvalidArgumentException $e) {
  sf_fail($e->getMessage());
}

$known = array_column(sf_containers(), 'name');
if (!in_array($name, $known, true)) sf_fail('No such container: '.$name);

$raw = json_decode((string)($_POST['schedule'] ?? ''), true);
if (!is_array($raw)) sf_fail('The schedule is not valid JSON');

try {
  $clean = sf_schedule_normalise($raw);
} catch (InvalidArgumentException $e) {
  sf_fail($e->getMessage());
}

$all = sf_schedules_load();
if ($clean === null) unset($all[$name]); else $all[$name] = $clean;

if (!sf_schedules_save($all)) sf_fail('Could not write '.SF_SCHEDULES, 500);

sf_ok(['schedules' => (object)sf_schedules_load()]);
