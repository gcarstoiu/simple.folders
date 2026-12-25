<?PHP
/* simple.folders - the Compose tab's read endpoint.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 *   GET include/Stacks.php  ->  { ok, plugin, pluginVersion, stacks[],
 *                                 outside[], containers[], stats{},
 *                                 columns{}, schedules{}, stackSchedules{} }
 *
 * As Data.php does for the Docker tab: one request, so the stacks and their
 * containers can never disagree. stacks are Compose Manager's, in start
 * order; outside are Compose projects it does not hold. CPU and memory
 * come over the dockerload channel.
 */

require_once __DIR__.'/lib/Paths.php';
require_once __DIR__.'/lib/Guard.php';

sf_install_error_handler();

require_once __DIR__.'/lib/Containers.php';
require_once __DIR__.'/lib/Columns.php';
require_once __DIR__.'/lib/Schedules.php';
require_once __DIR__.'/lib/Compose.php';

$kind = sf_cm_kind();
if ($kind === '') sf_fail('Compose Manager is not installed');

$host = class_exists('DockerUtil') ? DockerUtil::host() : (defined('SF_HOST') ? SF_HOST : '');
$all = sf_cm_assemble(sf_containers(), $kind, $host);
$schedules = sf_schedules_load();

/* "5 stacks · 17 containers · 14 running · 1 exited with an error ·
 * 1 update ready" */
$running = 0; $errors = 0; $unhealthy = 0; $restarting = 0; $updates = 0;
foreach ($all['containers'] as $ct) {
  if (!empty($ct['composeUpdate'])) $updates++;
  if (($ct['run'] ?? '') === 'restarting') { $restarting++; continue; }
  if ($ct['state'] === 'running') {
    $running++;
    if (($ct['health'] ?? '') === 'unhealthy') $unhealthy++;
    continue;
  }
  $code = $ct['exitCode'] ?? null;
  if ($ct['state'] === 'stopped' && $code !== null && $code !== 0 && $code !== 143) $errors++;
}

/* Only what this tab shows: the schedules of its containers, and its
 * stacks'. */
$names = array_flip(array_column($all['containers'], 'name'));

sf_ok([
  'plugin'         => $kind,
  'pluginVersion'  => sf_cm_version(),
  'arrayStarted'   => sf_cm_array_started(),
  'stacks'         => $all['stacks'],
  'outside'        => $all['outside'],
  'containers'     => $all['containers'],
  'stats'          => [
    'stacks'     => count($all['stacks']) + count($all['outside']),
    'containers' => count($all['containers']),
    'running'    => $running,
    'errors'     => $errors,
    'unhealthy'  => $unhealthy,
    'restarting' => $restarting,
    'updates'    => $updates,
  ],
  'columns'        => sf_columns_load('compose'),
  'schedules'      => (object)array_intersect_key($schedules['containers'], $names),
  'stackSchedules' => (object)$schedules['stacks'],
]);
