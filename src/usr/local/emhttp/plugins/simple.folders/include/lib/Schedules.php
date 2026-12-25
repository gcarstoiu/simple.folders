<?PHP
/* simple.folders - schedules: restart, off hours, auto-update, for one
 * container or for a whole folder.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Shape on disk:
 *
 *   { "version": 2,
 *     "containers": { "<name>": {
 *       "restart": { "days": [1, 4], "time": "04:00" },
 *       "off":     { "stop": "01:00", "start": "07:00" },
 *       "update":  { "days": [1, 2, 3, 4, 5, 6, 7], "time": "03:00" } } },
 *     "folders": { "<folder id>": { the same parts, "skip": ["<name>"] } },
 *     "stacks":  { "<stack>": { the same parts, "skip": ["<name>"] } } }
 *
 * A stack is a Compose Manager stack, keyed by its folder under projects/
 * (lib/Compose.php), and covers its containers as a folder covers its
 * members. Its jobs go through Compose, not through Unraid's templates:
 * restart and off hours stop and start the containers it covers, and an
 * auto-update pulls their images and brings up what changed. A Compose
 * container's own auto-update does the same for its one service.
 *
 * Days are ISO weekdays, 1 = Monday ... 7 = Sunday. A part that is off is
 * left out, and an entry with nothing on is not listed at all. Containers
 * are keyed by name, like folder members: an update recreates a container
 * with a new id but the same name. Version 1 stored auto-update as true,
 * meaning every day at 03:00, and loads as exactly that.
 *
 * A folder's schedule covers its members, in its start order, except those
 * in "skip". A member it covers runs on the folder's schedule alone; its own
 * stays stored, set aside, and counts again once the member is skipped,
 * leaves the folder, or the folder's schedule goes. Membership is worked out
 * when a job runs, so a container that joins by rule or label is covered
 * from then on.
 *
 * The schedules run from cron, in the server's local time. Each save rewrites
 * schedules.cron next to this file and runs Unraid's update_cron, as
 * parse_cron_cfg() does for Unraid's own scheduled jobs. Every line calls
 * scripts/schedule.php, which does the work through Unraid's own Docker code.
 */

require_once __DIR__.'/Paths.php';
require_once __DIR__.'/Guard.php';

const SF_SCHEDULE_VERSION = 2;

/* What version 1's auto-update meant: every day, at this time. */
const SF_SCHEDULE_UPDATE_AT = '03:00';
const SF_SCHEDULE_EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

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

/* ISO weekdays, each once, in order; anything else dropped. */
function sf_clean_days($raw): array {
  $days = [];
  foreach ((array)$raw as $d) {
    $d = (int)$d;
    if ($d >= 1 && $d <= 7 && !in_array($d, $days, true)) $days[] = $d;
  }
  sort($days);
  return $days;
}

/* Restart and auto-update: days and one time. No day picked means the part
 * is off, as the dialog shows it. */
function sf_clean_days_time($raw): ?array {
  if (!is_array($raw)) return null;
  $days = sf_clean_days($raw['days'] ?? []);
  if (!$days) return null;
  return ['days' => $days, 'time' => sf_clean_time($raw['time'] ?? '')];
}

/* One container's or folder's schedule in a known-good shape, or null when
 * nothing is on. Throws for a value the user can fix (a bad time); drops
 * what cannot be anything (a day of 9). A folder's also keeps which members
 * it skips. */
function sf_schedule_normalise($raw, bool $folder = false): ?array {
  if (!is_array($raw)) return null;
  $out = [];

  $restart = sf_clean_days_time($raw['restart'] ?? null);
  if ($restart) $out['restart'] = $restart;

  if (is_array($raw['off'] ?? null)) {
    $stop  = sf_clean_time($raw['off']['stop'] ?? '');
    $start = sf_clean_time($raw['off']['start'] ?? '');
    if ($stop === $start) throw new InvalidArgumentException('Off hours need a stop time and a different start time');
    $out['off'] = ['stop' => $stop, 'start' => $start];
  }

  $update = $raw['update'] ?? null;
  if (is_array($update)) {
    $update = sf_clean_days_time($update);
    if ($update) $out['update'] = $update;
  } elseif (sf_clean_bool($update)) {
    $out['update'] = ['days' => SF_SCHEDULE_EVERY_DAY, 'time' => SF_SCHEDULE_UPDATE_AT];
  }

  if (!$out) return null;

  if ($folder) {
    $skip = [];
    foreach ((array)($raw['skip'] ?? []) as $name) {
      try {
        $name = sf_clean_container_name((string)$name);
        if (!in_array($name, $skip, true)) $skip[] = $name;
      } catch (InvalidArgumentException $e) {
        /* drop: not a container name */
      }
    }
    natcasesort($skip);
    $out['skip'] = array_values($skip);
  }
  return $out;
}

/* A whole map of container schedules, as loaded or imported. Entries that
 * cannot be salvaged are dropped rather than guessed at. */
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

/* The same for folders, keyed by folder id (lib/Store.php). */
function sf_folder_schedules_clean($raw): array {
  $all = [];
  foreach ((array)$raw as $id => $schedule) {
    if (!preg_match('/^[a-z0-9-]{1,48}$/', (string)$id)) continue;
    try {
      $clean = sf_schedule_normalise($schedule, true);
      if ($clean !== null) $all[(string)$id] = $clean;
    } catch (InvalidArgumentException $e) {
      /* drop: a time is unusable */
    }
  }
  ksort($all, SORT_STRING);
  return $all;
}

/* The same for stacks, keyed by stack. */
function sf_stack_schedules_clean($raw): array {
  $all = [];
  foreach ((array)$raw as $key => $schedule) {
    try {
      $clean = sf_schedule_normalise($schedule, true);
      if ($clean !== null) $all[sf_clean_stack_key((string)$key)] = $clean;
    } catch (InvalidArgumentException $e) {
      /* drop: the key or a time is unusable */
    }
  }
  ksort($all, SORT_NATURAL | SORT_FLAG_CASE);
  return $all;
}

/* ------------------------------------------------------------------------
 * Load / save
 *
 * As ['containers' => [name => schedule], 'folders' => [id => schedule],
 *     'stacks' => [stack => schedule]].
 * ---------------------------------------------------------------------- */

function sf_schedules_load(): array {
  $raw = is_file(SF_SCHEDULES) ? json_decode((string)@file_get_contents(SF_SCHEDULES), true) : null;
  if (!is_array($raw)) $raw = [];
  return [
    'containers' => sf_schedules_clean($raw['containers'] ?? []),
    'folders'    => sf_folder_schedules_clean($raw['folders'] ?? []),
    'stacks'     => sf_stack_schedules_clean($raw['stacks'] ?? []),
  ];
}

/* Saves the maps and hands the new cron lines to cron. */
function sf_schedules_save(array $all): bool {
  sf_ensure_dirs();
  $all = [
    'containers' => sf_schedules_clean($all['containers'] ?? []),
    'folders'    => sf_folder_schedules_clean($all['folders'] ?? []),
    'stacks'     => sf_stack_schedules_clean($all['stacks'] ?? []),
  ];
  $payload = json_encode(
    ['version' => SF_SCHEDULE_VERSION, 'containers' => (object)$all['containers'],
     'folders' => (object)$all['folders'], 'stacks' => (object)$all['stacks']],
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
 * restart, two per off hours (stop, then start), for a container, a folder
 * or a stack, and one for each time an auto-update falls at, on every day
 * any of them is due: that run works out which are due that day.
 *
 * A container's own lines stay while a folder's schedule covers it; the
 * job skips it then. Which folder it is in can change without a save. */
function sf_schedules_cron_text(array $all): string {
  $lines = [];
  $updates = [];
  $add = function (?array $update) use (&$updates) {
    if ($update) $updates[$update['time']] = array_merge($updates[$update['time']] ?? [], $update['days']);
  };

  foreach ($all['containers'] ?? [] as $name => $s) {
    if (isset($s['restart'])) $lines[] = sf_cron_line($s['restart']['time'], sf_cron_days($s['restart']['days']), 'restart', $name);
    if (isset($s['off'])) {
      $lines[] = sf_cron_line($s['off']['stop'], '*', 'stop', $name);
      $lines[] = sf_cron_line($s['off']['start'], '*', 'start', $name);
    }
    $add($s['update'] ?? null);
  }
  foreach ($all['folders'] ?? [] as $id => $s) {
    if (isset($s['restart'])) $lines[] = sf_cron_line($s['restart']['time'], sf_cron_days($s['restart']['days']), 'folder-restart', $id);
    if (isset($s['off'])) {
      $lines[] = sf_cron_line($s['off']['stop'], '*', 'folder-stop', $id);
      $lines[] = sf_cron_line($s['off']['start'], '*', 'folder-start', $id);
    }
    $add($s['update'] ?? null);
  }
  foreach ($all['stacks'] ?? [] as $key => $s) {
    if (isset($s['restart'])) $lines[] = sf_cron_line($s['restart']['time'], sf_cron_days($s['restart']['days']), 'stack-restart', (string)$key);
    if (isset($s['off'])) {
      $lines[] = sf_cron_line($s['off']['stop'], '*', 'stack-stop', (string)$key);
      $lines[] = sf_cron_line($s['off']['start'], '*', 'stack-start', (string)$key);
    }
    $add($s['update'] ?? null);
  }
  ksort($updates);
  foreach ($updates as $time => $days) $lines[] = sf_cron_line($time, sf_cron_days(sf_clean_days($days)), 'update', $time);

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
 * Who runs on which schedule
 *
 * $folders is what a job sees when it runs, from the io's 'folders':
 * [id => ['name' => ..., 'members' => [names, in start order],
 *         'delay' => seconds between starts, 'reverseStop' => bool]].
 * ---------------------------------------------------------------------- */

/* The folder whose schedule covers this container, or null when its own
 * schedule (if any) is the one that counts. */
function sf_schedule_follows(string $name, array $folders, array $all): ?string {
  foreach ($folders as $id => $f) {
    if (!in_array($name, $f['members'], true)) continue;
    $s = $all['folders'][$id] ?? null;
    return ($s !== null && !in_array($name, $s['skip'] ?? [], true)) ? (string)$id : null;
  }
  return null;
}

/* The members a folder's schedule covers, in its start order. */
function sf_schedule_covered(string $id, array $folders, array $all): array {
  $skip = $all['folders'][$id]['skip'] ?? [];
  return array_values(array_filter($folders[$id]['members'] ?? [], fn($n) => !in_array($n, $skip, true)));
}

/* $stacks is what a job sees of Compose Manager's stacks, from the io's
 * 'stacks': [stack => ['name' => ..., 'containers' => [names, in Compose's
 * order], 'services' => [container name => service]]]. */

/* The stack whose schedule covers this container, or null. */
function sf_schedule_follows_stack(string $name, array $stacks, array $all): ?string {
  foreach ($stacks as $key => $st) {
    if (!in_array($name, $st['containers'], true)) continue;
    $s = $all['stacks'][$key] ?? null;
    return ($s !== null && !in_array($name, $s['skip'] ?? [], true)) ? (string)$key : null;
  }
  return null;
}

/* The containers a stack's schedule covers. */
function sf_schedule_stack_covered(string $key, array $stacks, array $all): array {
  $skip = $all['stacks'][$key]['skip'] ?? [];
  return array_values(array_filter($stacks[$key]['containers'] ?? [], fn($n) => !in_array($n, $skip, true)));
}

/* The stack a container belongs to, as [stack, service], or null. */
function sf_schedule_stack_of(string $name, array $stacks): ?array {
  foreach ($stacks as $key => $st) {
    if (in_array($name, $st['containers'], true)) return [(string)$key, (string)($st['services'][$name] ?? '')];
  }
  return null;
}

/* ------------------------------------------------------------------------
 * Running a job
 *
 * Kept free of Docker and of the clock so it can be tested: the script
 * passes in how to read the containers and folders, how to act on a
 * container, how to check for and install updates, how to wait, which day
 * it is, and where to log.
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
 *   restart|stop|start <container name>
 *   folder-restart|folder-stop|folder-start <folder id>
 *   stack-restart|stack-stop|stack-start <stack>
 *   update <HH:MM>
 *
 *   $io['containers']()             -> [name => container]  (fresh each call)
 *   $io['folders']()                -> as above "Who runs on which schedule"
 *   $io['docker'](action, id)       -> what Docker answered; the state
 *                                      afterwards decides whether it worked
 *   $io['check']()                  -> runs Unraid's check for updates
 *   $io['update'](names)            -> runs Unraid's update_container
 *   $io['sleep'](seconds)           -> a folder's delay between starts
 *   $io['today']()                  -> ISO weekday when the job began
 *   $io['notify'](subject, text)    -> one Unraid notification
 *   $io['log'](line)
 *   $io['stacks']()                 -> as above, Compose Manager's stacks
 *   $io['compose'](stack, action, services)
 *                                   -> ['ok' => bool, 'output' => text];
 *                                      action restart|stop|start|pull|up,
 *                                      services [] for the whole stack
 */
function sf_schedule_run(string $job, string $arg, array $all, array $io): array {
  $done = [];
  $say = function (string $line) use (&$done, $io) { $done[] = $line; $io['log']($line); };

  if ($job === 'update') {
    sf_schedule_run_update($arg, $all, $io, $say);
    return $done;
  }
  if (strpos($job, 'folder-') === 0) {
    sf_schedule_run_folder(substr($job, 7), $arg, $all, $io, $say);
    return $done;
  }
  if (strpos($job, 'stack-') === 0) {
    sf_schedule_run_stack(substr($job, 6), $arg, $all, $io, $say);
    return $done;
  }

  $name = $arg;
  $s = $all['containers'][$name] ?? [];
  if (!isset($s[$job === 'restart' ? 'restart' : 'off'])) { $say("$job $name: no longer scheduled, skipped"); return $done; }

  $folders = $io['folders']();
  $fid = sf_schedule_follows($name, $folders, $all);
  if ($fid !== null) { $say("$job $name: set aside, the folder ".$folders[$fid]['name']."'s schedule covers it"); return $done; }
  $stacks = isset($io['stacks']) ? $io['stacks']() : [];
  $sid = sf_schedule_follows_stack($name, $stacks, $all);
  if ($sid !== null) { $say("$job $name: set aside, the stack ".$stacks[$sid]['name']."'s schedule covers it"); return $done; }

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

/* A folder's restart or off hours, over the members its schedule covers.
 *
 * As the folder's own Restart all, Stop all and Start all do (actions.js):
 * stops go in stop order (last to first when the folder stops in reverse),
 * starts in start order with the folder's delay between them, and a
 * restart stops every running member before it starts them again. */
function sf_schedule_run_folder(string $job, string $id, array $all, array $io, callable $say): void {
  $s = $all['folders'][$id] ?? [];
  if (!isset($s[$job === 'restart' ? 'restart' : 'off'])) { $say("folder-$job $id: no longer scheduled, skipped"); return; }

  $folders = $io['folders']();
  if (!isset($folders[$id])) { $say("folder-$job $id: no such folder, skipped"); return; }
  $f = $folders[$id];
  $names = sf_schedule_covered($id, $folders, $all);
  $cts = $io['containers']();

  $in = fn(array $states) => array_values(array_filter($names, fn($n) => in_array($cts[$n]['state'] ?? '', $states, true)));
  $targets = $job === 'restart' ? $in(['running']) : ($job === 'stop' ? $in(['running', 'paused']) : $in(['stopped']));
  if (!$targets) {
    $say($f['name'].': '.['restart' => 'nothing running, so nothing restarted', 'stop' => 'already stopped', 'start' => 'already running'][$job]);
    return;
  }

  $answers = [];
  $failed = [];
  $stopOrder = !empty($f['reverseStop']) ? array_reverse($targets) : $targets;

  $stopAll = function (array $order) use ($io, &$cts, &$answers, &$failed) {
    foreach ($order as $n) $answers[$n] = sf_schedule_answer($io['docker']('stop', $cts[$n]['id']));
    $cts = $io['containers']();
    foreach ($order as $n) if (($cts[$n]['state'] ?? 'missing') !== 'stopped') $failed[$n] = $cts[$n]['state'] ?? 'missing';
  };
  $startAll = function (array $order) use ($io, $f, &$cts, &$answers, &$failed) {
    $first = true;
    foreach ($order as $n) {
      if (!$first && (int)($f['delay'] ?? 0) > 0) $io['sleep']((int)$f['delay']);
      $first = false;
      $answers[$n] = sf_schedule_answer($io['docker']('start', $cts[$n]['id']));
    }
    $cts = $io['containers']();
    foreach ($order as $n) if (($cts[$n]['state'] ?? 'missing') !== 'running') $failed[$n] = $cts[$n]['state'] ?? 'missing';
  };

  if ($job === 'stop') {
    $stopAll($stopOrder);
  } elseif ($job === 'start') {
    $startAll($targets);
  } else {
    $stopAll($stopOrder);
    /* One that would not stop is not started again: it never went down. */
    $startAll(array_values(array_filter($targets, fn($n) => !isset($failed[$n]))));
  }

  $did = ['restart' => 'restarted', 'stop' => 'stopped for its off hours', 'start' => 'started after its off hours'][$job];
  foreach ($targets as $n) {
    if (!isset($failed[$n])) $say($f['name'].": $n $did");
  }
  foreach ($failed as $n => $state) $say($f['name'].": $n failed, it is $state");
  if (!$failed) return;

  $at = $job === 'restart' ? $s['restart']['time'] : ($job === 'stop' ? $s['off']['stop'] : $s['off']['start']);
  $one = count($failed) === 1;
  $who = $one ? array_key_first($failed) : count($failed).' containers';
  $subject = $who.' in '.$f['name'].' '.[
    'restart' => "did not restart at $at",
    'stop'    => ($one ? 'did not stop for its off hours' : 'did not stop for their off hours')." at $at",
    'start'   => "did not start again at $at",
  ][$job];
  $text = [];
  foreach ($failed as $n => $state) {
    $line = $state === 'missing' ? "$n: Docker no longer lists it" : "$n: Docker reports it as $state";
    if (($answers[$n] ?? '') !== '') $line .= ' and answered: '.$answers[$n];
    $text[] = $line.'.';
  }
  sf_schedule_failed($io, $subject, implode(' ', $text));
}

/* A stack's restart or off hours, over the containers its schedule covers,
 * through Compose: it stops and starts them in the order their stack says
 * (depends_on), which a container at a time could not. Off hours stop and
 * start; nothing is removed or recreated. */
function sf_schedule_run_stack(string $job, string $key, array $all, array $io, callable $say): void {
  $s = $all['stacks'][$key] ?? [];
  if (!isset($s[$job === 'restart' ? 'restart' : 'off'])) { $say("stack-$job $key: no longer scheduled, skipped"); return; }

  $stacks = $io['stacks']();
  if (!isset($stacks[$key])) { $say("stack-$job $key: no such stack, skipped"); return; }
  $st = $stacks[$key];
  $names = sf_schedule_stack_covered($key, $stacks, $all);
  $cts = $io['containers']();

  $in = fn(array $states) => array_values(array_filter($names, fn($n) => in_array($cts[$n]['state'] ?? '', $states, true)));
  $targets = $job === 'restart' ? $in(['running']) : ($job === 'stop' ? $in(['running', 'paused']) : $in(['stopped']));
  if (!$targets) {
    $say($st['name'].': '.['restart' => 'nothing running, so nothing restarted', 'stop' => 'already stopped', 'start' => 'already running'][$job]);
    return;
  }

  /* The whole stack when its schedule covers all of it and all of it is
   * acted on; else the services of the containers it acts on. */
  $whole = count($targets) === count($st['containers']);
  $services = $whole ? [] : sf_schedule_services($targets, $st);
  $answer = $io['compose']($key, $job, $services);

  $after = $io['containers']();
  $want = $job === 'stop' ? 'stopped' : 'running';
  $failed = [];
  foreach ($targets as $n) {
    $state = $after[$n]['state'] ?? 'missing';
    if ($state !== $want) $failed[$n] = $state;
  }
  /* A restart leaves them running either way: Compose's answer decides. */
  if (!$failed && empty($answer['ok']) && $job === 'restart') foreach ($targets as $n) $failed[$n] = 'running, but Compose reported an error';

  $did = ['restart' => 'restarted', 'stop' => 'stopped for its off hours', 'start' => 'started after its off hours'][$job];
  foreach ($targets as $n) if (!isset($failed[$n])) $say($st['name'].": $n $did");
  foreach ($failed as $n => $state) $say($st['name'].": $n failed, it is $state");
  if (!$failed) return;

  $at = $job === 'restart' ? $s['restart']['time'] : ($job === 'stop' ? $s['off']['stop'] : $s['off']['start']);
  $one = count($failed) === 1;
  $who = $one ? array_key_first($failed) : count($failed).' containers';
  $subject = $who.' in '.$st['name'].' '.[
    'restart' => "did not restart at $at",
    'stop'    => ($one ? 'did not stop for its off hours' : 'did not stop for their off hours')." at $at",
    'start'   => "did not start again at $at",
  ][$job];
  $text = [];
  foreach ($failed as $n => $state) $text[] = $state === 'missing' ? "$n: Docker no longer lists it." : "$n: Docker reports it as $state.";
  $tail = sf_schedule_output_tail((string)($answer['output'] ?? ''));
  if (empty($answer['ok']) && $tail !== '') $text[] = 'Compose said: '.$tail;
  sf_schedule_failed($io, $subject, implode(' ', $text));
}

/* The Compose services of some of a stack's containers, each once. */
function sf_schedule_services(array $names, array $st): array {
  $out = [];
  foreach ($names as $n) {
    $svc = (string)($st['services'][$n] ?? '');
    if ($svc !== '' && !in_array($svc, $out, true)) $out[] = $svc;
  }
  return $out;
}

/* The last line or two of Compose's output, for a notification. */
function sf_schedule_output_tail(string $output): string {
  $lines = array_values(array_filter(array_map('trim', explode("\n", $output)), 'strlen'));
  return mb_substr(implode(' ', array_slice($lines, -2)), 0, 300);
}

/* Every auto-update due at this time today: members of a folder whose
 * schedule covers them, in its start order, then containers on their own,
 * by name. Checked first; only those with a new version are updated. */
function sf_schedule_run_update(string $at, array $all, array $io, callable $say): void {
  $today = (int)$io['today']();
  $dueAt = fn(?array $s) => isset($s['update']) && $s['update']['time'] === $at && in_array($today, $s['update']['days'], true);

  $folders = $io['folders']();
  $stacks = isset($io['stacks']) ? $io['stacks']() : [];
  $names = [];
  foreach ($folders as $id => $f) {
    if ($dueAt($all['folders'][$id] ?? null)) array_push($names, ...sf_schedule_covered((string)$id, $folders, $all));
  }
  $own = [];
  foreach ($all['containers'] as $name => $s) {
    if ($dueAt($s) && sf_schedule_follows((string)$name, $folders, $all) === null
        && sf_schedule_follows_stack((string)$name, $stacks, $all) === null) $own[] = (string)$name;
  }
  natcasesort($own);
  $names = array_values(array_unique(array_merge($names, $own)));

  /* Compose containers update through their stack, not Unraid's templates:
   * a stack's schedule covers its containers, and a Compose container due
   * on its own (or in a folder) goes with its stack, for its service. */
  $byStack = [];
  foreach ($stacks as $key => $st) {
    if ($dueAt($all['stacks'][$key] ?? null)) {
      foreach (sf_schedule_stack_covered((string)$key, $stacks, $all) as $n) $byStack[$key][] = $n;
    }
  }
  $names = array_values(array_filter($names, function ($n) use ($stacks, &$byStack) {
    $of = sf_schedule_stack_of($n, $stacks);
    if ($of === null) return true;
    if (!in_array($n, $byStack[$of[0]] ?? [], true)) $byStack[$of[0]][] = $n;
    return false;
  }));

  if (!$names && !$byStack) { $say("auto-update at $at: nothing due today"); return; }

  foreach ($byStack as $key => $members) sf_schedule_update_stack((string)$key, $members, $stacks[$key], $at, $io, $say);
  if (!$names) return;

  $io['check']();
  $cts = $io['containers']();
  $due = array_values(array_filter($names, fn($n) => (int)($cts[$n]['update'] ?? 0) === 1));
  if (!$due) { $say('auto-update: '.implode(', ', $names).' up to date'); return; }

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
    sf_schedule_failed($io,
      count($failed) === 1 ? array_key_first($failed)." did not update at $at" : count($failed)." containers did not update at $at",
      implode('. ', array_map(fn($n, $why) => "$n: $why", array_keys($failed), $failed)).'.');
  }
}

/* A stack's auto-update for some of its containers: their images are
 * pulled, then those that were running are brought up, which recreates
 * only a container whose image changed. One that was stopped stays
 * stopped (off hours, say); it gets its new image when it next comes up. */
function sf_schedule_update_stack(string $key, array $members, array $st, string $at, array $io, callable $say): void {
  $before = $io['containers']();
  $whole = count($members) === count($st['containers']);
  $running = array_values(array_filter($members, fn($n) => ($before[$n]['state'] ?? '') === 'running'));
  $runningAll = count($running) === count($st['containers']);

  $pull = $io['compose']($key, 'pull', $whole ? [] : sf_schedule_services($members, $st));
  $up = ['ok' => true, 'output' => ''];
  if (!empty($pull['ok']) && $running) {
    $up = $io['compose']($key, 'up', $runningAll ? [] : sf_schedule_services($running, $st));
  }

  $after = $io['containers']();
  $renewed = array_values(array_filter($members, fn($n) => isset($before[$n], $after[$n]) && $before[$n]['id'] !== $after[$n]['id']));
  $down = array_values(array_filter($running, fn($n) => ($after[$n]['state'] ?? 'missing') !== 'running'));

  if (!empty($pull['ok']) && !empty($up['ok']) && !$down) {
    $say('auto-update: '.$st['name'].': '.($renewed ? implode(', ', $renewed).' updated' : 'up to date'));
    return;
  }

  $failedStep = empty($pull['ok']) ? 'pull' : 'up';
  $say('auto-update: '.$st['name'].' failed at '.$failedStep.($down ? ', '.implode(', ', $down).' not running' : ''));
  $text = [];
  if ($down) $text[] = 'Not running after it: '.implode(', ', $down).'.';
  $tail = sf_schedule_output_tail((string)(empty($pull['ok']) ? $pull['output'] : $up['output']));
  if ($tail !== '') $text[] = 'Compose said: '.$tail;
  sf_schedule_failed($io, $st['name']." did not update at $at", implode(' ', $text) ?: 'Compose reported an error.');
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
