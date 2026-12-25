<?PHP
/* simple.folders - exporting and importing folder definitions.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 *   GET  ?action=export            download folders.json
 *   POST action=import payload=<json>
 *
 * The file holds the folder definitions and the schedules, for containers,
 * folders and Compose stacks. An import replaces every folder definition, and the
 * schedules when the file has them, and NEVER touches a container: nothing is started, stopped,
 * removed or recreated. Containers are referenced by name, so a backup
 * restores onto a rebuilt server as long as the container names match.
 */

require_once __DIR__.'/lib/Paths.php';
require_once __DIR__.'/lib/Guard.php';

/* Armed before any further include, so a failure inside Unraid's own
 * DockerClient.php is reported as JSON rather than a blank 500. */
sf_install_error_handler();

require_once __DIR__.'/lib/Store.php';
require_once __DIR__.'/lib/Schedules.php';

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'GET') {
  if (($_GET['action'] ?? '') !== 'export') sf_fail('Unknown action');
  $schedules = sf_schedules_load();

  $payload = json_encode([
    'version'    => SF_SCHEMA_VERSION,
    'exported'   => gmdate('c'),
    'folders'    => sf_store_load(),
    'schedules'       => (object)$schedules['containers'],
    'folderSchedules' => (object)$schedules['folders'],
    'stackSchedules'  => (object)$schedules['stacks'],
  ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

  header('Content-Type: application/json');
  header('Content-Disposition: attachment; filename="simple.folders-'.gmdate('Ymd-Hi').'.json"');
  header('Content-Length: '.strlen($payload));
  echo $payload;
  exit;
}

sf_require_post();

if (($_POST['action'] ?? '') !== 'import') sf_fail('Unknown action');

$raw = json_decode((string)($_POST['payload'] ?? ''), true);
if (!is_array($raw)) sf_fail('That file is not valid JSON');

/* Accept both the export wrapper and a bare folders.json. */
$list = $raw['folders'] ?? null;
if (!is_array($list)) sf_fail('That file does not contain any folders');

/* Run every entry through the same normaliser the store uses, so an
 * imported file cannot introduce a shape the rest of the code does not
 * expect. Entries that cannot be salvaged are dropped, not guessed at. */
$folders = [];
$seenIds = [];
$seenNames = [];
$skipped = 0;

foreach ($list as $entry) {
  $folder = sf_store_normalise($entry);
  if ($folder === null) { $skipped++; continue; }

  /* Ids and names must stay unique, whatever the file says. */
  if (isset($seenNames[mb_strtolower($folder['name'])])) { $skipped++; continue; }
  if (isset($seenIds[$folder['id']])) $folder['id'] = sf_unique_id($folders, $folder['name']);

  $seenIds[$folder['id']] = true;
  $seenNames[mb_strtolower($folder['name'])] = true;
  $folders[] = $folder;
}

/* One container, one folder - the file may not have respected that. */
$claimed = [];
foreach ($folders as $i => $folder) {
  $keep = [];
  foreach ($folder['members'] as $name) {
    if (isset($claimed[$name])) continue;
    $claimed[$name] = true;
    $keep[] = $name;
  }
  $folders[$i]['members'] = $keep;
}

if (!sf_store_save($folders)) sf_fail('Could not write to '.SF_FOLDERS, 500);

/* Schedules only when the file has them: a backup made before schedules
 * existed leaves the current ones alone. One made before folder schedules
 * has none for folders. Either way a folder's schedule goes with a folder
 * the import did not bring back. */
$fromFile = isset($raw['schedules']) && is_array($raw['schedules']);
$current = sf_schedules_load();
$schedules = $fromFile
  ? ['containers' => sf_schedules_clean($raw['schedules']),
     'folders'    => sf_folder_schedules_clean(is_array($raw['folderSchedules'] ?? null) ? $raw['folderSchedules'] : []),
     /* A file from before stacks had schedules leaves them as they are. */
     'stacks'     => is_array($raw['stackSchedules'] ?? null) ? sf_stack_schedules_clean($raw['stackSchedules']) : $current['stacks']]
  : $current;
$schedules['folders'] = array_intersect_key($schedules['folders'], array_flip(array_column($folders, 'id')));
if (!sf_schedules_save($schedules)) sf_fail('Could not write to '.SF_SCHEDULES, 500);

sf_ok(['folders' => count($folders), 'skipped' => $skipped,
       'schedules' => $fromFile ? count($schedules['containers']) + count($schedules['folders']) : null]);
