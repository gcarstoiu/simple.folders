<?PHP
/* simple.folders - running container schedules from cron.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 *   php -f schedule.php restart <name>
 *   php -f schedule.php stop <name>             off hours begin
 *   php -f schedule.php start <name>            off hours end
 *   php -f schedule.php folder-restart <id>     the same for a folder's members
 *   php -f schedule.php folder-stop <id>
 *   php -f schedule.php folder-start <id>
 *   php -f schedule.php stack-restart <stack>   the same for a Compose stack,
 *   php -f schedule.php stack-stop <stack>      through Compose
 *   php -f schedule.php stack-start <stack>
 *   php -f schedule.php update <HH:MM>          every auto-update due at that time today
 *   php -f schedule.php cron                    rewrite schedules.cron from schedules.json
 *
 * The lines in schedules.cron call this (lib/Schedules.php). The plugin's
 * install step calls "cron", so the lines come back after a reinstall.
 *
 * One job at a time: a job that falls due while another runs (a restart
 * during a long night of updates) waits for it, then runs.
 *
 * What each job did goes to the syslog, tagged simple.folders. A job that
 * failed also leaves one warning in Unraid's notifications.
 */

/* Under /usr/local/emhttp, so the web server could reach it: refuse. */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

require_once __DIR__.'/../include/lib/Paths.php';
require_once __DIR__.'/../include/lib/Guard.php';
require_once __DIR__.'/../include/lib/Schedules.php';
require_once __DIR__.'/../include/lib/Store.php';
require_once __DIR__.'/../include/lib/Compose.php';

/* Unraid's Docker code warns freely and carries on; log, never stop. */
set_error_handler(function ($severity, $message, $file, $line) {
  if (error_reporting() & $severity) sf_log('schedule: warning: '.$message.' in '.basename($file).':'.$line);
  return true;
});
set_exception_handler(function ($e) {
  sf_log('schedule: '.$e->getMessage());
  exit(1);
});

/* At file scope, for the reason given at the top of lib/Containers.php.
 * Cron has no web server to set the document root that file reads. */
$_SERVER['DOCUMENT_ROOT'] = $_SERVER['DOCUMENT_ROOT'] ?? '/usr/local/emhttp';
require_once __DIR__.'/../include/lib/Containers.php';

/* The day the job fell due, before any wait for the lock. */
$today = (int)date('N');

$job = (string)($argv[1] ?? '');
$arg = isset($argv[2]) ? (string)$argv[2] : null;
/* 2026.12.07a's single nightly line, should cron still hold it. */
if ($job === 'update' && $arg === null) $arg = SF_SCHEDULE_UPDATE_AT;

if ($job === 'cron' && $arg === null) {
  exit(sf_schedules_apply_cron(sf_schedules_load()) ? 0 : 1);
}
try {
  if (in_array($job, ['restart', 'stop', 'start'], true) && $arg !== null) $arg = sf_clean_container_name($arg);
  elseif (in_array($job, ['folder-restart', 'folder-stop', 'folder-start'], true) && $arg !== null && preg_match('/^[a-z0-9-]{1,48}$/', $arg)) { /* a folder id */ }
  elseif (in_array($job, ['stack-restart', 'stack-stop', 'stack-start'], true) && $arg !== null) $arg = sf_clean_stack_key($arg);
  elseif ($job === 'update' && $arg !== null) $arg = sf_clean_time($arg);
  else throw new InvalidArgumentException('unknown job');
} catch (InvalidArgumentException $e) {
  fwrite(STDERR, "usage: schedule.php restart|stop|start <name> | folder-restart|folder-stop|folder-start <folder id> | stack-restart|stack-stop|stack-start <stack> | update <HH:MM> | cron\n");
  exit(2);
}

sf_ensure_dirs();
$lock = fopen(SF_RUN_DIR.'/schedule.lock', 'c');
if (!$lock || !flock($lock, LOCK_EX)) {
  sf_log('schedule: could not take the lock, '.$job.' '.$arg.' not run');
  exit(1);
}

$containers = function () {
  if (class_exists('DockerClient')) {
    $client = new DockerClient();
    if (method_exists($client, 'flushCaches')) $client->flushCaches();
  }
  $map = [];
  foreach (sf_containers() as $ct) $map[$ct['name']] = $ct;
  return $map;
};

sf_schedule_run($job, $arg, sf_schedules_load(), [
  /* Fresh every time: the state after an action decides whether it worked. */
  'containers' => $containers,

  /* Each folder's members as the page shows them (Data.php): stored ones in
   * start order, then those joined by label or rule. */
  'folders' => function () use ($containers) {
    $cts = array_values($containers());
    $folders = sf_store_load();
    $assigned = sf_resolve_membership($folders, $cts);
    $out = [];
    foreach ($folders as $f) {
      $out[$f['id']] = ['name' => $f['name'], 'members' => sf_folder_members($f, $assigned, $cts),
                        'delay' => (int)$f['delay'], 'reverseStop' => (bool)$f['reverseStop']];
    }
    return $out;
  },

  /* The calls behind Unraid's own Start, Stop and Restart (Events.php).
   * What they return differs between Unraid versions, so the state
   * afterwards decides; the answer only goes into a failure's notice. */
  'docker' => function (string $action, string $id) {
    $client = new DockerClient();
    if ($action === 'restart') return $client->restartContainer($id);
    if ($action === 'stop') return $client->stopContainer($id);
    return $client->startContainer($id);
  },

  /* Unraid's own Check for Updates, the endpoint the page posts to. */
  'check' => function () {
    exec(SF_PHP.' -f '.escapeshellarg(SF_DOCKER_MAN.'/include/DockerUpdate.php').' > /dev/null 2>&1');
  },

  /* Unraid's own update: pull, recreate, and put each container back in
   * the state it was in. Names joined by "*", URL-encoded, as in Update.php. */
  'update' => function (array $names) {
    $arg = implode('*', array_map('rawurlencode', $names));
    exec(escapeshellcmd(SF_DOCKER_MAN.'/scripts/update_container').' '.escapeshellarg($arg).' > /dev/null 2>&1');
  },

  /* A failed job: one warning in Unraid's notifications, linked to the
   * Docker page. notify names its file after the event and the second, so
   * two notices in the same second would be one: wait for the next. Jobs
   * run one at a time, so this is the only writer. */
  'notify' => function (string $subject, string $text) {
    $mark = SF_RUN_DIR.'/notified';
    if ((int)@file_get_contents($mark) >= time()) sleep(1);
    exec(escapeshellcmd(SF_NOTIFY).' -e '.escapeshellarg('Simple Folders').' -s '.escapeshellarg($subject)
        .' -d '.escapeshellarg($text).' -i warning -l '.escapeshellarg('/Docker').' > /dev/null 2>&1');
    @file_put_contents($mark, (string)time());
  },

  /* Compose Manager's stacks and their containers, as the Compose tab
   * shows them (lib/Compose.php). */
  'stacks' => function () use ($containers) {
    $kind = sf_cm_kind();
    if ($kind === '') return [];
    $all = sf_cm_assemble(array_values($containers()), $kind);
    $services = array_column($all['containers'], 'service', 'name');
    $out = [];
    foreach ($all['stacks'] as $s) {
      $out[$s['key']] = ['name' => $s['name'], 'containers' => $s['containers'],
                         'services' => array_intersect_key($services, array_flip($s['containers']))];
    }
    return $out;
  },

  /* A command for a stack, or some of its services, through Compose with
   * the files and project Compose Manager uses. */
  'compose' => function (string $key, string $action, array $services) {
    $kind = sf_cm_kind();
    $stacks = sf_cm_stacks($kind);
    if (!isset($stacks[$key])) return ['ok' => false, 'output' => 'no such stack'];
    $answer = sf_cm_compose($stacks[$key], $kind, $action, $services);
    sf_log('schedule: compose '.$key.' '.$action.($services ? ' '.implode(',', $services) : '').($answer['ok'] ? '' : ' failed'));
    return $answer;
  },

  'sleep' => function (int $seconds) { sleep($seconds); },
  'today' => function () use ($today) { return $today; },

  'log' => function (string $line) { sf_log('schedule: '.$line); },
]);

flock($lock, LOCK_UN);
