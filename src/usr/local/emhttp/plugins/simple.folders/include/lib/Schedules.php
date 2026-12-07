<?PHP
/* simple.folders - container schedules: restart, off hours, auto-update.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Shape on disk:
 *
 *   { "version": 1, "containers": { "<name>": {
 *       "restart": { "days": [1, 4], "time": "04:00" },
 *       "off":     { "stop": "01:00", "start": "07:00" },
 *       "update":  true } } }
 *
 * Days are ISO weekdays, 1 = Monday ... 7 = Sunday. A part that is off is
 * left out, and a container with nothing on is not listed at all. Keyed by
 * name, like folder members: an update recreates a container with a new id
 * but the same name.
 *
 * The schedules run from cron, in the server's local time. Each save rewrites
 * schedules.cron next to this file and runs Unraid's update_cron, as
 * parse_cron_cfg() does for Unraid's own scheduled jobs. Every line calls
 * scripts/schedule.php, which does the work through Unraid's own Docker code.
 */

require_once __DIR__.'/Paths.php';
require_once __DIR__.'/Guard.php';

const SF_SCHEDULE_VERSION = 1;

/* Auto-update has no time of its own: every container set to update itself
 * is checked, and updated if there is a new version, in one run at night. */
const SF_SCHEDULE_UPDATE_AT = '03:00';

/* ------------------------------------------------------------------------
 * Validation
 * ---------------------------------------------------------------------- */

/* "HH:MM", 24-hour. */
function sf_clean_time($raw): string {
  $time = trim((string)$raw);
  if (!preg_match('/^([01]\d|2[0-3]):([0-5]\d)$/', $time)) {
    throw new InvalidArgumentException('Not a valid time: '.$time);
  }
  return $time;
}

/* One container's schedule in a known-good shape, or null when nothing is
 * on. Throws for a value the user can fix (a bad time); drops what cannot
 * be anything (a day of 9). */
function sf_schedule_normalise($raw): ?array {
  if (!is_array($raw)) return null;
  $out = [];

  if (is_array($raw['restart'] ?? null)) {
    $days = [];
    foreach ((array)($raw['restart']['days'] ?? []) as $d) {
      $d = (int)$d;
      if ($d >= 1 && $d <= 7 && !in_array($d, $days, true)) $days[] = $d;
    }
    sort($days);
    /* No day picked means no restart, as the dialog shows it. */
    if ($days) $out['restart'] = ['days' => $days, 'time' => sf_clean_time($raw['restart']['time'] ?? '')];
  }

  if (is_array($raw['off'] ?? null)) {
    $stop  = sf_clean_time($raw['off']['stop'] ?? '');
    $start = sf_clean_time($raw['off']['start'] ?? '');
    if ($stop === $start) throw new InvalidArgumentException('Off hours need a stop time and a different start time');
    $out['off'] = ['stop' => $stop, 'start' => $start];
  }

  if (sf_clean_bool($raw['update'] ?? false)) $out['update'] = true;

  return $out ?: null;
}

/* A whole map, as loaded or imported. Entries that cannot be salvaged are
 * dropped rather than guessed at. */
function sf_schedules_clean($raw): array {
  $all = [];
  foreach ((array)$raw as $name => $schedule) {
    try {
      $clean = sf_schedule_normalise($schedule);
      if ($clean !== null) $all[sf_clean_container_name((string)$name)] = $clean;
    } catch (InvalidArgumentException $e) {
      /* drop: the name or a time is unusable */
    }
  }
  ksort($all, SORT_NATURAL | SORT_FLAG_CASE);
  return $all;
}

/* ------------------------------------------------------------------------
 * Load / save
 * ---------------------------------------------------------------------- */

function sf_schedules_load(): array {
  if (!is_file(SF_SCHEDULES)) return [];
  $raw = json_decode((string)@file_get_contents(SF_SCHEDULES), true);
  if (!is_array($raw)) return [];
  return sf_schedules_clean($raw['containers'] ?? []);
}

/* Saves the map and hands the new cron lines to cron. */
function sf_schedules_save(array $all): bool {
  sf_ensure_dirs();
  $all = sf_schedules_clean($all);
  $payload = json_encode(
    ['version' => SF_SCHEDULE_VERSION, 'containers' => (object)$all],
    JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES
  );
  if (!sf_write_atomic(SF_SCHEDULES, $payload."\n")) return false;
  return sf_schedules_apply_cron($all);
}

/* ------------------------------------------------------------------------
 * Cron
 * ---------------------------------------------------------------------- */

/* Unraid's cron counts Sunday as 0. */
function sf_cron_days(array $days): string {
  if (count($days) === 7) return '*';
  $cron = array_map(fn($d) => $d === 7 ? 0 : $d, $days);
  sort($cron);
  return implode(',', $cron);
}

function sf_cron_line(string $time, string $days, string ...$args): string {
  [$hour, $min] = array_map('intval', explode(':', $time));
  $cmd = SF_PHP.' -f '.escapeshellarg(SF_SCHEDULE_SCRIPT);
  foreach ($args as $arg) $cmd .= ' '.escapeshellarg($arg);
  return "$min $hour * * $days $cmd > /dev/null 2>&1";
}

/* The whole cron file, or '' when nothing is scheduled. One line per
 * restart, two per off hours (stop, then start), and one for every
 * auto-update. */
function sf_schedules_cron_text(array $all): string {
  $lines = [];
  $update = false;
  foreach ($all as $name => $s) {
    if (isset($s['restart'])) $lines[] = sf_cron_line($s['restart']['time'], sf_cron_days($s['restart']['days']), 'restart', $name);
    if (isset($s['off'])) {
      $lines[] = sf_cron_line($s['off']['stop'], '*', 'stop', $name);
      $lines[] = sf_cron_line($s['off']['start'], '*', 'start', $name);
    }
    if (!empty($s['update'])) $update = true;
  }
  if ($update) $lines[] = sf_cron_line(SF_SCHEDULE_UPDATE_AT, '*', 'update');
  if (!$lines) return '';
  return "# Generated Simple Folders container schedules:\n".implode("\n", $lines)."\n";
}

/* Write or remove schedules.cron, then let Unraid reload every plugin's
 * cron lines. */
function sf_schedules_apply_cron(array $all): bool {
  $text = sf_schedules_cron_text($all);
  if ($text === '') {
    if (is_file(SF_SCHEDULES_CRON) && !@unlink(SF_SCHEDULES_CRON)) return false;
  } elseif (!sf_write_atomic(SF_SCHEDULES_CRON, $text)) {
    return false;
  }
  if (SF_UPDATE_CRON !== '' && is_file(SF_UPDATE_CRON)) exec(escapeshellcmd(SF_UPDATE_CRON).' > /dev/null 2>&1');
  return true;
}

/* ------------------------------------------------------------------------
 * Running a job
 *
 * Kept free of Docker and of the clock so it can be tested: the script
 * passes in how to read the containers, how to act on one, how to check for
 * and install updates, and where to log.
 * ---------------------------------------------------------------------- */

/* What a job does to one container, judged from its state alone.
 *
 * Off hours act only at their two times. A container started by hand in the
 * middle of its off hours stays on, and one stopped by hand before they
 * begin is started at their end, as "Start at" says. */
function sf_schedule_decide(string $job, ?array $ct): array {
  if ($ct === null) return [null, 'no such container'];
  $state = $ct['state'] ?? '';
  switch ($job) {
    case 'restart':
      /* As a folder's Restart all: a stopped or paused container is left
       * as it is. */
      return $state === 'running' ? ['restart', 'restarted'] : [null, 'not running, so not restarted'];
    case 'stop':
      return ($state === 'running' || $state === 'paused') ? ['stop', 'stopped for its off hours'] : [null, 'already stopped'];
    case 'start':
      return $state === 'stopped' ? ['start', 'started after its off hours'] : [null, 'already running'];
  }
  return [null, 'unknown job'];
}

/* Runs one job and returns what happened, one line per container.
 *
 *   $io['containers']()             -> [name => container]  (fresh each call)
 *   $io['docker'](action, id)       -> what Docker answered; the state
 *                                      afterwards decides whether it worked
 *   $io['check']()                  -> runs Unraid's check for updates
 *   $io['update'](names)            -> runs Unraid's update_container
 *   $io['notify'](subject, text)    -> one Unraid notification
 *   $io['log'](line)
 */
function sf_schedule_run(string $job, ?string $name, array $schedules, array $io): array {
  $done = [];
  $say = function (string $line) use (&$done, $io) { $done[] = $line; $io['log']($line); };

  if ($job === 'update') {
    $names = array_keys(array_filter($schedules, fn($s) => !empty($s['update'])));
    if (!$names) { $say('auto-update: no container is set to update itself'); return $done; }

    $io['check']();
    $cts = $io['containers']();
    $due = array_values(array_filter($names, fn($n) => (int)($cts[$n]['update'] ?? 0) === 1));
    if (!$due) { $say('auto-update: '.implode(', ', $names).' up to date'); return $done; }

    $io['update']($due);
    $after = $io['containers']();
    $failed = [];
    foreach ($due as $n) {
      if (!isset($after[$n])) $failed[$n] = 'missing after its update';
      elseif ((int)($after[$n]['update'] ?? 0) === 1) $failed[$n] = 'its new version did not install';
      else $say("auto-update: $n updated");
    }
    foreach ($failed as $n => $why) $say("auto-update: $n failed, $why");
    if ($failed) {
      $at = SF_SCHEDULE_UPDATE_AT;
      sf_schedule_failed($io,
        count($failed) === 1 ? array_key_first($failed)." did not update at $at" : count($failed)." containers did not update at $at",
        implode('. ', array_map(fn($n, $why) => "$n: $why", array_keys($failed), $failed)).'.');
    }
    return $done;
  }

  if (!isset($schedules[$name])) { $say("$job $name: no longer scheduled, skipped"); return $done; }

  $cts = $io['containers']();
  [$action, $note] = sf_schedule_decide($job, $cts[$name] ?? null);
  if ($action === null) { $say("$job $name: $note"); return $done; }

  $answer = $io['docker']($action, $cts[$name]['id']);
  $detail = sf_schedule_answer($answer);
  $state = $io['containers']()[$name]['state'] ?? 'missing';
  $want = $action === 'stop' ? 'stopped' : 'running';
  /* A stop or start shows in the state. A restart leaves a container
   * running either way, so for it Docker's answer decides too. */
  if ($state === $want && ($action !== 'restart' || $detail === '')) { $say("$name $note"); return $done; }

  $say("$job $name failed: it is $state");
  $s = $schedules[$name];
  $subject = [
    'restart' => "$name did not restart at ".($s['restart']['time'] ?? ''),
    'stop'    => "$name did not stop for its off hours at ".($s['off']['stop'] ?? ''),
    'start'   => "$name did not start again at ".($s['off']['start'] ?? ''),
  ][$job];
  $text = $state === 'missing' ? 'Docker no longer lists it.' : "Docker reports it as $state.";
  if ($detail !== '') $text .= " Docker answered: $detail";
  sf_schedule_failed($io, $subject, $text);
  return $done;
}

/* What Docker answered, when it was not plain success. Unraid's
 * DockerClient returns true, or a text from its own table ("Server error",
 * "No such container", "Error code 502"); an HTTP code is read the same way. */
function sf_schedule_answer($answer): string {
  if (is_string($answer)) return trim($answer);
  if (is_int($answer) && $answer >= 400) return 'HTTP '.$answer;
  return '';
}

/* A failed job, once: one Unraid notification, whatever failed in it.
 * Nothing is sent for a job that worked. */
function sf_schedule_failed(array $io, string $subject, string $text): void {
  $io['notify']($subject, $text);
}
