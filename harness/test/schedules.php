<?PHP
/* simple.folders - tests for container schedules on the server side:
 * what is stored, the cron lines made from it, what a job does, and where a
 * new column lands in a saved layout.
 *
 *   php harness/test/schedules.php        (run.sh runs it first)
 *
 * No Docker and no cron: a job is handed fake containers and a fake Docker,
 * and the cron file goes to a scratch directory.
 *
 * NOT part of the plugin package. Never shipped.
 */

$scratch = sys_get_temp_dir().'/sf-schedules-test-'.getmypid();
define('SF_CONFIG_DIR', $scratch.'/config');
define('SF_RUN_DIR', $scratch.'/run');
define('SF_UPDATE_CRON', '');

$lib = dirname(__DIR__, 2).'/src/usr/local/emhttp/plugins/simple.folders/include/lib';
require_once $lib.'/Schedules.php';
require_once $lib.'/Columns.php';

$passed = 0; $failed = 0;
function check(string $name, callable $fn): void {
  global $passed, $failed;
  try { $fn(); $passed++; echo "  ok   $name\n"; }
  catch (Throwable $e) { $failed++; echo "  FAIL $name\n       ".$e->getMessage()."\n"; }
}
function same($got, $want, string $what = ''): void {
  if ($got !== $want) {
    throw new Exception(($what ? "$what: " : '').'got '.var_export($got, true).', wanted '.var_export($want, true));
  }
}
function throws(callable $fn, string $what): void {
  try { $fn(); } catch (InvalidArgumentException $e) { return; }
  throw new Exception("$what should have been refused");
}

$CMD = "/usr/bin/php -f '/usr/local/emhttp/plugins/simple.folders/scripts/schedule.php'";

/* ------------------------------------------------------------------ */

$DAILY = [1, 2, 3, 4, 5, 6, 7];

check('a schedule is stored in one shape', function () use ($DAILY) {
  same(sf_schedule_normalise([
    'restart' => ['days' => [4, 1, 4, 9, 0], 'time' => '04:00'],
    'off'     => ['stop' => '01:00', 'start' => '07:00'],
    'update'  => ['days' => [7, 6, 6], 'time' => '02:15'],
  ]), [
    'restart' => ['days' => [1, 4], 'time' => '04:00'],
    'off'     => ['stop' => '01:00', 'start' => '07:00'],
    'update'  => ['days' => [6, 7], 'time' => '02:15'],
  ]);
});

check('version 1\'s auto-update, a plain true, is every day at 03:00', function () use ($DAILY) {
  same(sf_schedule_normalise(['update' => true]), ['update' => ['days' => $DAILY, 'time' => '03:00']]);
  same(sf_schedule_normalise(['update' => 'true']), ['update' => ['days' => $DAILY, 'time' => '03:00']]);
  @mkdir(SF_CONFIG_DIR, 0755, true);
  file_put_contents(SF_SCHEDULES, json_encode(['version' => 1, 'containers' => [
    'plex' => ['restart' => ['days' => [1, 4], 'time' => '04:00'], 'update' => true]]]));
  same(sf_schedules_load(), ['containers' => ['plex' => [
    'restart' => ['days' => [1, 4], 'time' => '04:00'],
    'update'  => ['days' => $DAILY, 'time' => '03:00']]], 'folders' => [], 'stacks' => []]);
});

check('nothing on is no schedule, and no day picked is no restart or update', function () {
  same(sf_schedule_normalise(['restart' => null, 'off' => null, 'update' => null]), null);
  same(sf_schedule_normalise(['update' => false]), null);
  same(sf_schedule_normalise(['restart' => ['days' => [], 'time' => '04:00']]), null);
  same(sf_schedule_normalise(['update' => ['days' => [], 'time' => '03:00']]), null);
});

check('bad times are refused', function () {
  throws(fn() => sf_schedule_normalise(['restart' => ['days' => [1], 'time' => '24:00']]), '24:00');
  throws(fn() => sf_schedule_normalise(['restart' => ['days' => [1], 'time' => '4:00']]), '4:00');
  throws(fn() => sf_schedule_normalise(['update' => ['days' => [1], 'time' => '']]), 'an update with no time');
  throws(fn() => sf_schedule_normalise(['off' => ['stop' => '01:00', 'start' => '']]), 'an empty start');
  throws(fn() => sf_schedule_normalise(['off' => ['stop' => '01:00', 'start' => '01:00']]), 'the same stop and start');
});

check('a folder\'s schedule keeps the members it skips; nothing on drops it, skips and all', function () {
  same(sf_schedule_normalise(['off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => ['sonarr', 'Plex', '../x', 'sonarr']], true),
       ['off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => ['Plex', 'sonarr']]);
  same(sf_schedule_normalise(['restart' => ['days' => [7], 'time' => '04:00']], true),
       ['restart' => ['days' => [7], 'time' => '04:00'], 'skip' => []]);
  same(sf_schedule_normalise(['skip' => ['plex']], true), null);
  same(sf_schedule_normalise(['restart' => ['days' => [7], 'time' => '04:00'], 'skip' => ['plex']]),
       ['restart' => ['days' => [7], 'time' => '04:00']], 'a container has no skip');
});

check('a loaded map drops what it cannot use', function () use ($DAILY) {
  same(sf_schedules_clean([
    'plex'      => ['update' => true],
    '../etc'    => ['update' => true],
    'radarr'    => ['restart' => ['days' => [1], 'time' => 'noon']],
    'nothing'   => [],
  ]), ['plex' => ['update' => ['days' => $DAILY, 'time' => '03:00']]]);
  same(sf_folder_schedules_clean([
    'f-media' => ['update' => true],
    'F Media' => ['update' => true],
    'f-ai'    => ['skip' => ['ollama']],
  ]), ['f-media' => ['update' => ['days' => $DAILY, 'time' => '03:00'], 'skip' => []]]);
});

check('cron lines: restart days, Sunday as 0, every day as *', function () use ($CMD) {
  same(sf_schedules_cron_text(['containers' => [
    'plex'          => ['restart' => ['days' => [1, 4], 'time' => '04:00']],
    'homeassistant' => ['restart' => ['days' => [1, 2, 3, 4, 5, 6, 7], 'time' => '05:30']],
    'redis'         => ['restart' => ['days' => [6, 7], 'time' => '23:05']],
  ]]),
    "# Generated Simple Folders container schedules:\n".
    "0 4 * * 1,4 $CMD 'restart' 'plex' > /dev/null 2>&1\n".
    "30 5 * * * $CMD 'restart' 'homeassistant' > /dev/null 2>&1\n".
    "5 23 * * 0,6 $CMD 'restart' 'redis' > /dev/null 2>&1\n");
});

check('cron lines: off hours every day, folders, and one auto-update line per time on every day one is due', function () use ($CMD, $DAILY) {
  same(sf_schedules_cron_text([
    'containers' => [
      'ollama' => ['off' => ['stop' => '01:00', 'start' => '07:00']],
      'plex'   => ['update' => ['days' => $DAILY, 'time' => '03:00']],
      'radarr' => ['update' => ['days' => [7], 'time' => '05:00']],
      'sonarr' => ['update' => ['days' => [1], 'time' => '03:00']],
    ],
    'folders' => [
      'f-ai'    => ['off' => ['stop' => '00:30', 'start' => '06:00'], 'skip' => []],
      'f-media' => ['restart' => ['days' => [6], 'time' => '04:15'], 'update' => ['days' => [1, 3], 'time' => '05:00'], 'skip' => []],
    ],
  ]),
    "# Generated Simple Folders container schedules:\n".
    "0 1 * * * $CMD 'stop' 'ollama' > /dev/null 2>&1\n".
    "0 7 * * * $CMD 'start' 'ollama' > /dev/null 2>&1\n".
    "30 0 * * * $CMD 'folder-stop' 'f-ai' > /dev/null 2>&1\n".
    "0 6 * * * $CMD 'folder-start' 'f-ai' > /dev/null 2>&1\n".
    "15 4 * * 6 $CMD 'folder-restart' 'f-media' > /dev/null 2>&1\n".
    "0 3 * * * $CMD 'update' '03:00' > /dev/null 2>&1\n".
    "0 5 * * 0,1,3 $CMD 'update' '05:00' > /dev/null 2>&1\n");
  same(sf_schedules_cron_text(['containers' => [], 'folders' => []]), '');
});

check('saving writes the schedules and the cron file; nothing left removes it', function () use ($DAILY) {
  same(sf_schedules_save(['containers' => ['plex' => ['update' => true]], 'folders' => ['f-ai' => ['restart' => ['days' => [7], 'time' => '04:30']]]]), true);
  same(sf_schedules_load(), [
    'containers' => ['plex' => ['update' => ['days' => $DAILY, 'time' => '03:00']]],
    'folders'    => ['f-ai' => ['restart' => ['days' => [7], 'time' => '04:30'], 'skip' => []]],
    'stacks'     => []]);
  same(json_decode(file_get_contents(SF_SCHEDULES), true)['version'], 2, 'stored as version 2');
  same(is_file(SF_SCHEDULES_CRON), true, 'cron file after a save');
  same(sf_schedules_save(['containers' => [], 'folders' => []]), true);
  same(is_file(SF_SCHEDULES_CRON), false, 'cron file with nothing scheduled');
  same(json_decode(file_get_contents(SF_SCHEDULES), true), ['version' => 2, 'containers' => [], 'folders' => [], 'stacks' => []]);
});

check('a job acts on what the container is doing', function () {
  same(sf_schedule_decide('restart', ['state' => 'running']), ['restart', 'restarted']);
  same(sf_schedule_decide('restart', ['state' => 'stopped'])[0], null);
  same(sf_schedule_decide('restart', ['state' => 'paused'])[0], null);
  same(sf_schedule_decide('stop', ['state' => 'running'])[0], 'stop');
  same(sf_schedule_decide('stop', ['state' => 'paused'])[0], 'stop');
  same(sf_schedule_decide('stop', ['state' => 'stopped'])[0], null);
  same(sf_schedule_decide('start', ['state' => 'stopped'])[0], 'start');
  same(sf_schedule_decide('start', ['state' => 'running'])[0], null, 'started by hand in its off hours');
  same(sf_schedule_decide('restart', null), [null, 'no such container']);
});

check('a folder\'s schedule covers its members unless skipped; its members\' own are set aside', function () {
  $folders = ['f-media' => ['name' => 'Media', 'members' => ['plex', 'sonarr', 'radarr'], 'delay' => 0, 'reverseStop' => true],
              'f-ai'    => ['name' => 'AI', 'members' => ['ollama'], 'delay' => 0, 'reverseStop' => true]];
  $all = ['containers' => [], 'folders' => ['f-media' => ['update' => ['days' => [1], 'time' => '03:00'], 'skip' => ['sonarr']]]];
  same(sf_schedule_follows('plex', $folders, $all), 'f-media');
  same(sf_schedule_follows('sonarr', $folders, $all), null, 'skipped');
  same(sf_schedule_follows('ollama', $folders, $all), null, 'its folder has no schedule');
  same(sf_schedule_follows('redis', $folders, $all), null, 'in no folder');
  same(sf_schedule_covered('f-media', $folders, $all), ['plex', 'radarr']);
});

/* A fake server: containers by name, and Docker calls that change them.
 * Containers named in $fail do not change. */
function fake(array $cts, array $fail = [], array $folders = []): object {
  $f = new stdClass;
  $f->cts = $cts;
  $f->folders = $folders;
  $f->today = 1;
  $f->calls = [];
  $f->log = [];
  $f->notes = [];
  $f->io = [
    'containers' => function () use ($f) { return $f->cts; },
    'folders' => function () use ($f) { return $f->folders; },
    'docker' => function ($action, $id) use ($f, $fail) {
      foreach ($f->cts as $n => $ct) {
        if ($ct['id'] !== $id) continue;
        $f->calls[] = "$action $n";
        if (in_array($n, $fail, true) || in_array("$n:$action", $fail, true)) return 'refused';
        $to = ['restart' => ['running' => 'running'], 'stop' => ['running' => 'stopped', 'paused' => 'stopped'], 'start' => ['stopped' => 'running']][$action];
        if (isset($to[$ct['state']])) $f->cts[$n]['state'] = $to[$ct['state']];
      }
      return true;
    },
    'check' => function () use ($f) { $f->calls[] = 'check'; },
    'update' => function ($names) use ($f, $fail) {
      $f->calls[] = 'update '.implode(',', $names);
      foreach ($names as $n) if (!in_array($n, $fail, true)) $f->cts[$n]['update'] = 0;
    },
    'sleep' => function ($s) use ($f) { $f->calls[] = "wait $s"; },
    'today' => function () use ($f) { return $f->today; },
    'notify' => function ($subject, $text) use ($f) { $f->notes[] = [$subject, $text]; },
    'log' => function ($line) use ($f) { $f->log[] = $line; },
  ];
  return $f;
}
$own = fn(array $containers) => ['containers' => $containers, 'folders' => []];

check('restart, stop and start reach Docker and say what happened', function () use ($own) {
  $cts = ['plex' => ['id' => 'a1', 'state' => 'running'], 'ollama' => ['id' => 'b2', 'state' => 'running']];
  $s = $own(['plex' => ['restart' => ['days' => [1], 'time' => '04:00']], 'ollama' => ['off' => ['stop' => '01:00', 'start' => '07:00']]]);
  $f = fake($cts);
  same(sf_schedule_run('restart', 'plex', $s, $f->io), ['plex restarted']);
  same(sf_schedule_run('stop', 'ollama', $s, $f->io), ['ollama stopped for its off hours']);
  same(sf_schedule_run('start', 'ollama', $s, $f->io), ['ollama started after its off hours']);
  same($f->calls, ['restart plex', 'stop ollama', 'start ollama']);
  same(count($f->log), 3, 'every outcome is logged');
  same($f->notes, [], 'nothing is sent when a job works');
});

check('a job that is not due anything leaves the container alone', function () use ($own) {
  $f = fake(['plex' => ['id' => 'a1', 'state' => 'stopped']]);
  $s = $own(['plex' => ['restart' => ['days' => [1], 'time' => '04:00']]]);
  same(sf_schedule_run('restart', 'plex', $s, $f->io), ['restart plex: not running, so not restarted']);
  same(sf_schedule_run('restart', 'gone', $s, $f->io), ['restart gone: no longer scheduled, skipped']);
  same(sf_schedule_run('stop', 'plex', $s, $f->io), ['stop plex: no longer scheduled, skipped'], 'it has no off hours');
  same($f->calls, []);
  same($f->notes, [], 'a job with nothing to do is not a failure');
});

check('a container\'s own job is set aside while its folder\'s schedule covers it', function () {
  $folders = ['f-media' => ['name' => 'Media', 'members' => ['plex', 'sonarr'], 'delay' => 0, 'reverseStop' => true]];
  $all = ['containers' => ['plex' => ['restart' => ['days' => [1], 'time' => '04:00']], 'sonarr' => ['restart' => ['days' => [1], 'time' => '04:00']]],
          'folders' => ['f-media' => ['off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => ['sonarr']]]];
  $f = fake(['plex' => ['id' => 'a1', 'state' => 'running'], 'sonarr' => ['id' => 'b2', 'state' => 'running']], [], $folders);
  same(sf_schedule_run('restart', 'plex', $all, $f->io), ["restart plex: set aside, the folder Media's schedule covers it"]);
  same(sf_schedule_run('restart', 'sonarr', $all, $f->io), ['sonarr restarted'], 'skipped by the folder, so its own runs');
  same($f->calls, ['restart sonarr']);
});

check('a folder restarts its running members: stopped last to first, started first to last with its delay', function () {
  $folders = ['f-media' => ['name' => 'Media', 'members' => ['plex', 'sonarr', 'radarr', 'prowlarr', 'bazarr'], 'delay' => 5, 'reverseStop' => true]];
  $all = ['containers' => [], 'folders' => ['f-media' => ['restart' => ['days' => [7], 'time' => '04:00'], 'skip' => ['bazarr']]]];
  $f = fake([
    'plex' => ['id' => 'a', 'state' => 'running'], 'sonarr' => ['id' => 'b', 'state' => 'running'], 'radarr' => ['id' => 'c', 'state' => 'running'],
    'prowlarr' => ['id' => 'd', 'state' => 'stopped'], 'bazarr' => ['id' => 'e', 'state' => 'running'],
  ], [], $folders);
  same(sf_schedule_run('folder-restart', 'f-media', $all, $f->io),
       ['Media: plex restarted', 'Media: sonarr restarted', 'Media: radarr restarted']);
  same($f->calls, ['stop radarr', 'stop sonarr', 'stop plex', 'start plex', 'wait 5', 'start sonarr', 'wait 5', 'start radarr'],
       'prowlarr is stopped and bazarr skipped, so neither is touched');
  same($f->notes, []);

  $folders['f-media']['reverseStop'] = false;
  $folders['f-media']['delay'] = 0;
  $f = fake(['plex' => ['id' => 'a', 'state' => 'running'], 'sonarr' => ['id' => 'b', 'state' => 'paused']], [], $folders);
  sf_schedule_run('folder-restart', 'f-media', $all, $f->io);
  same($f->calls, ['stop plex', 'start plex'], 'a paused member is left as it is, as Restart all does');
});

check('a folder\'s off hours stop its members in stop order and start them in start order', function () {
  $folders = ['f-ai' => ['name' => 'AI', 'members' => ['ollama', 'open-webui', 'searxng'], 'delay' => 3, 'reverseStop' => true]];
  $all = ['containers' => [], 'folders' => ['f-ai' => ['off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => []]]];
  $f = fake(['ollama' => ['id' => 'a', 'state' => 'running'], 'open-webui' => ['id' => 'b', 'state' => 'paused'], 'searxng' => ['id' => 'c', 'state' => 'stopped']], [], $folders);
  same(sf_schedule_run('folder-stop', 'f-ai', $all, $f->io),
       ['AI: ollama stopped for its off hours', 'AI: open-webui stopped for its off hours']);
  same(sf_schedule_run('folder-start', 'f-ai', $all, $f->io),
       ['AI: ollama started after its off hours', 'AI: open-webui started after its off hours', 'AI: searxng started after its off hours']);
  same($f->calls, ['stop open-webui', 'stop ollama', 'start ollama', 'wait 3', 'start open-webui', 'wait 3', 'start searxng']);
  same(sf_schedule_run('folder-start', 'f-ai', $all, $f->io), ['AI: already running']);
  same(sf_schedule_run('folder-restart', 'f-ai', $all, $f->io), ['folder-restart f-ai: no longer scheduled, skipped']);
  same(sf_schedule_run('folder-stop', 'f-gone', ['containers' => [], 'folders' => ['f-gone' => $all['folders']['f-ai']]], $f->io),
       ['folder-stop f-gone: no such folder, skipped']);
  same($f->notes, []);
});

check('a folder\'s failed run sends one notification, naming each container that failed', function () {
  $folders = ['f-media' => ['name' => 'Media', 'members' => ['plex', 'sonarr', 'radarr'], 'delay' => 0, 'reverseStop' => true]];
  $all = ['containers' => [], 'folders' => ['f-media' => ['restart' => ['days' => [7], 'time' => '04:00'], 'off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => []]]];
  $cts = ['plex' => ['id' => 'a', 'state' => 'running'], 'sonarr' => ['id' => 'b', 'state' => 'running'], 'radarr' => ['id' => 'c', 'state' => 'running']];

  $f = fake($cts, ['sonarr:start'], $folders);
  same(sf_schedule_run('folder-restart', 'f-media', $all, $f->io),
       ['Media: plex restarted', 'Media: radarr restarted', 'Media: sonarr failed, it is stopped']);
  same($f->notes, [['sonarr in Media did not restart at 04:00', 'sonarr: Docker reports it as stopped and answered: refused.']]);

  $f = fake($cts, ['plex:stop'], $folders);
  sf_schedule_run('folder-restart', 'f-media', $all, $f->io);
  same($f->calls, ['stop radarr', 'stop sonarr', 'stop plex', 'start sonarr', 'start radarr'], 'one that would not stop is not started');

  $f = fake($cts, ['plex', 'radarr'], $folders);
  sf_schedule_run('folder-stop', 'f-media', $all, $f->io);
  same($f->notes, [['2 containers in Media did not stop for their off hours at 01:00',
                    'radarr: Docker reports it as running and answered: refused. plex: Docker reports it as running and answered: refused.']]);
});

check('what Docker answered goes into the notice only when it is an error', function () {
  same(sf_schedule_answer(204), '');
  same(sf_schedule_answer(true), '');
  same(sf_schedule_answer(null), '');
  same(sf_schedule_answer(500), 'HTTP 500');
  same(sf_schedule_answer(' no such container '), 'no such container');
});

check('auto-update checks first and updates only what has a new version', function () use ($own, $DAILY) {
  $cts = [
    'plex'   => ['id' => 'a1', 'state' => 'running', 'update' => 1],
    'sonarr' => ['id' => 'b2', 'state' => 'running', 'update' => 0],
    'radarr' => ['id' => 'c3', 'state' => 'stopped', 'update' => 1],
    'redis'  => ['id' => 'd4', 'state' => 'running', 'update' => 1],
  ];
  $at3 = ['days' => $DAILY, 'time' => '03:00'];
  $s = $own(['plex' => ['update' => $at3], 'sonarr' => ['update' => $at3], 'radarr' => ['update' => $at3]]);
  $f = fake($cts, ['radarr']);
  same(sf_schedule_run('update', '03:00', $s, $f->io), ['auto-update: plex updated', 'auto-update: radarr failed, its new version did not install']);
  same($f->calls, ['check', 'update plex,radarr']);
  same($f->notes, [['radarr did not update at 03:00', 'radarr: its new version did not install.']]);

  $f = fake(['sonarr' => ['id' => 'b2', 'state' => 'running', 'update' => 0]]);
  same(sf_schedule_run('update', '03:00', $own(['sonarr' => ['update' => $at3]]), $f->io), ['auto-update: sonarr up to date']);
  same($f->calls, ['check']);
  same(sf_schedule_run('update', '03:00', $own([]), $f->io), ['auto-update at 03:00: nothing due today']);
  same($f->calls, ['check'], 'nothing due, so no check');
  same($f->notes, [], 'nothing is sent when there was nothing to update');
});

check('auto-update runs only what is due at that time on that day, a folder\'s members first', function () use ($DAILY) {
  $folders = ['f-media' => ['name' => 'Media', 'members' => ['sonarr', 'plex', 'radarr'], 'delay' => 0, 'reverseStop' => true]];
  $all = [
    'containers' => [
      'plex'   => ['update' => ['days' => $DAILY, 'time' => '03:00']],        // set aside: Media covers it
      'radarr' => ['update' => ['days' => [1], 'time' => '03:00']],           // skipped by Media: its own counts
      'redis'  => ['update' => ['days' => [2], 'time' => '03:00']],           // not today
      'nginx'  => ['update' => ['days' => $DAILY, 'time' => '04:00']],        // not this time
      'immich' => ['update' => ['days' => [1, 3], 'time' => '03:00']],
    ],
    'folders' => ['f-media' => ['update' => ['days' => [1, 5], 'time' => '03:00'], 'skip' => ['radarr']]],
  ];
  $cts = [];
  foreach (['sonarr', 'plex', 'radarr', 'redis', 'nginx', 'immich'] as $i => $n) $cts[$n] = ['id' => "i$i", 'state' => 'running', 'update' => 1];
  $f = fake($cts, [], $folders);
  sf_schedule_run('update', '03:00', $all, $f->io);
  same($f->calls, ['check', 'update sonarr,plex,immich,radarr']);

  $f = fake($cts, [], $folders);
  $f->today = 2;
  sf_schedule_run('update', '03:00', $all, $f->io);
  same($f->calls, ['check', 'update redis'], 'on Tuesday');
});

check('one notification for an update run, however many containers failed in it', function () use ($own, $DAILY) {
  $cts = [
    'plex'   => ['id' => 'a1', 'state' => 'running', 'update' => 1],
    'radarr' => ['id' => 'c3', 'state' => 'running', 'update' => 1],
  ];
  $at = ['days' => $DAILY, 'time' => '02:45'];
  $f = fake($cts, ['plex', 'radarr']);
  $f->io['update'] = function ($names) use ($f) { unset($f->cts['plex']); };
  sf_schedule_run('update', '02:45', $own(['plex' => ['update' => $at], 'radarr' => ['update' => $at]]), $f->io);
  same($f->notes, [['2 containers did not update at 02:45', 'plex: missing after its update. radarr: its new version did not install.']]);
});

/* ------------------------------------------------------------------
 * Compose stacks
 * ---------------------------------------------------------------- */

/* The fake server again, with stacks and a fake Compose: an action on a
 * stack changes its containers' states, an update changes the ids of
 * those named in $newer. */
function fakeStacks(array $cts, array $stacks, array $fail = [], array $newer = []): object {
  $f = fake($cts);
  $f->stacks = $stacks;
  $f->io['stacks'] = function () use ($f) { return $f->stacks; };
  $f->io['compose'] = function ($key, $action, $services) use ($f, $fail, $newer) {
    $f->calls[] = "compose $key $action".($services ? ' '.implode(',', $services) : '');
    if (in_array("$key:$action", $fail, true)) return ['ok' => false, 'output' => "pulling\nError: simulated failure"];
    $st = $f->stacks[$key];
    foreach ($st['containers'] as $n) {
      if ($services && !in_array($st['services'][$n], $services, true)) continue;
      $state = $f->cts[$n]['state'];
      if ($action === 'stop' && $state !== 'stopped') $f->cts[$n]['state'] = 'stopped';
      if (($action === 'start' || $action === 'up') && $state === 'stopped') $f->cts[$n]['state'] = 'running';
      if ($action === 'up' && in_array($n, $newer, true)) $f->cts[$n]['id'] .= '-new';
    }
    return ['ok' => true, 'output' => ''];
  };
  return $f;
}

$PAPERLESS = ['paperless' => ['name' => 'paperless', 'containers' => ['broker', 'db', 'webserver'],
              'services' => ['broker' => 'broker', 'db' => 'db', 'webserver' => 'webserver']]];

check('a stack is stored by its folder\'s name, with the containers it skips', function () use ($DAILY) {
  same(sf_stack_schedules_clean([
    'paperless' => ['off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => ['webserver']],
    'my stack'  => ['update' => true],
    '../etc'    => ['update' => true],
    'empty'     => ['skip' => ['x']],
  ]), [
    'my stack'  => ['update' => ['days' => $DAILY, 'time' => '03:00'], 'skip' => []],
    'paperless' => ['off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => ['webserver']],
  ]);
});

check('cron lines: a stack\'s restart and off hours, and its auto-update in the line for its time', function () use ($CMD) {
  same(sf_schedules_cron_text(['containers' => [], 'folders' => [], 'stacks' => [
    'paperless' => ['restart' => ['days' => [1, 4], 'time' => '04:00'], 'off' => ['stop' => '01:00', 'start' => '07:00'],
                    'update' => ['days' => [7], 'time' => '03:00'], 'skip' => []],
  ]]),
    "# Generated Simple Folders container schedules:\n".
    "0 4 * * 1,4 $CMD 'stack-restart' 'paperless' > /dev/null 2>&1\n".
    "0 1 * * * $CMD 'stack-stop' 'paperless' > /dev/null 2>&1\n".
    "0 7 * * * $CMD 'stack-start' 'paperless' > /dev/null 2>&1\n".
    "0 3 * * 0 $CMD 'update' '03:00' > /dev/null 2>&1\n");
});

check('a stack\'s off hours stop and start it through Compose; one it skips is left alone', function () use ($PAPERLESS) {
  $cts = ['broker' => ['id' => 'a', 'state' => 'running'], 'db' => ['id' => 'b', 'state' => 'running'], 'webserver' => ['id' => 'c', 'state' => 'running']];
  $all = ['containers' => [], 'folders' => [], 'stacks' => ['paperless' => ['off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => []]]];
  $f = fakeStacks($cts, $PAPERLESS);
  same(sf_schedule_run('stack-stop', 'paperless', $all, $f->io),
       ['paperless: broker stopped for its off hours', 'paperless: db stopped for its off hours', 'paperless: webserver stopped for its off hours']);
  same(sf_schedule_run('stack-start', 'paperless', $all, $f->io)[0], 'paperless: broker started after its off hours');
  same(sf_schedule_run('stack-start', 'paperless', $all, $f->io), ['paperless: already running']);
  same($f->calls, ['compose paperless stop', 'compose paperless start'], 'the whole stack, so no services named');

  $all['stacks']['paperless']['skip'] = ['webserver'];
  $f = fakeStacks($cts, $PAPERLESS);
  sf_schedule_run('stack-stop', 'paperless', $all, $f->io);
  same($f->calls, ['compose paperless stop broker,db']);
  same($f->cts['webserver']['state'], 'running', 'skipped, so still running');
  same($f->notes, []);
});

check('a container\'s own job is set aside while its stack\'s schedule covers it', function () use ($PAPERLESS) {
  $cts = ['broker' => ['id' => 'a', 'state' => 'running'], 'db' => ['id' => 'b', 'state' => 'running'], 'webserver' => ['id' => 'c', 'state' => 'running']];
  $all = ['containers' => ['db' => ['restart' => ['days' => [1], 'time' => '04:00']], 'webserver' => ['restart' => ['days' => [1], 'time' => '04:00']]],
          'folders' => [], 'stacks' => ['paperless' => ['restart' => ['days' => [7], 'time' => '04:00'], 'skip' => ['webserver']]]];
  $f = fakeStacks($cts, $PAPERLESS);
  same(sf_schedule_run('restart', 'db', $all, $f->io), ["restart db: set aside, the stack paperless's schedule covers it"]);
  same(sf_schedule_run('restart', 'webserver', $all, $f->io), ['webserver restarted']);
});

check('a stack that does not stop sends one notification with what Compose said', function () use ($PAPERLESS) {
  $cts = ['broker' => ['id' => 'a', 'state' => 'running'], 'db' => ['id' => 'b', 'state' => 'running'], 'webserver' => ['id' => 'c', 'state' => 'running']];
  $all = ['containers' => [], 'folders' => [], 'stacks' => ['paperless' => ['off' => ['stop' => '01:00', 'start' => '07:00'], 'skip' => []]]];
  $f = fakeStacks($cts, $PAPERLESS, ['paperless:stop']);
  sf_schedule_run('stack-stop', 'paperless', $all, $f->io);
  same($f->notes, [['3 containers in paperless did not stop for their off hours at 01:00',
    'broker: Docker reports it as running. db: Docker reports it as running. webserver: Docker reports it as running. Compose said: pulling Error: simulated failure']]);
  same(sf_schedule_run('stack-stop', 'gone', ['containers' => [], 'folders' => [], 'stacks' => ['gone' => $all['stacks']['paperless']]], $f->io),
       ['stack-stop gone: no such stack, skipped']);
});

check('a stack\'s auto-update pulls, then brings up only what was running', function () use ($PAPERLESS, $DAILY) {
  $cts = ['broker' => ['id' => 'a', 'state' => 'running'], 'db' => ['id' => 'b', 'state' => 'running'], 'webserver' => ['id' => 'c', 'state' => 'running']];
  $all = ['containers' => [], 'folders' => [], 'stacks' => ['paperless' => ['update' => ['days' => $DAILY, 'time' => '03:00'], 'skip' => []]]];
  $f = fakeStacks($cts, $PAPERLESS, [], ['webserver']);
  same(sf_schedule_run('update', '03:00', $all, $f->io), ['auto-update: paperless: webserver updated']);
  same($f->calls, ['compose paperless pull', 'compose paperless up'], 'no Unraid check: nothing but the stack is due');

  $cts['db']['state'] = 'stopped';
  $f = fakeStacks($cts, $PAPERLESS);
  same(sf_schedule_run('update', '03:00', $all, $f->io), ['auto-update: paperless: up to date']);
  same($f->calls, ['compose paperless pull', 'compose paperless up broker,webserver'], 'db was stopped, so it stays stopped');
  same($f->cts['db']['state'], 'stopped');

  $f = fakeStacks($cts, $PAPERLESS, ['paperless:pull']);
  sf_schedule_run('update', '03:00', $all, $f->io);
  same($f->calls, ['compose paperless pull'], 'nothing is brought up after a failed pull');
  same($f->notes, [['paperless did not update at 03:00', 'Compose said: pulling Error: simulated failure']]);
});

check('a Compose container\'s own auto-update goes with its stack, for its service', function () use ($PAPERLESS, $DAILY) {
  $cts = ['broker' => ['id' => 'a', 'state' => 'running'], 'db' => ['id' => 'b', 'state' => 'running'],
          'webserver' => ['id' => 'c', 'state' => 'running'], 'plex' => ['id' => 'd', 'state' => 'running', 'update' => 1]];
  $at3 = ['days' => $DAILY, 'time' => '03:00'];
  $all = ['containers' => ['webserver' => ['update' => $at3], 'plex' => ['update' => $at3]], 'folders' => [], 'stacks' => []];
  $f = fakeStacks($cts, $PAPERLESS, [], ['webserver']);
  same(sf_schedule_run('update', '03:00', $all, $f->io), ['auto-update: paperless: webserver updated', 'auto-update: plex updated']);
  same($f->calls, ['compose paperless pull webserver', 'compose paperless up webserver', 'check', 'update plex']);
});

check('a saved column layout gets the Schedule column after Version', function () {
  same(sf_columns_clean(['status', 'version', 'network', 'cport', 'lan', 'cpu', 'memory', 'autostart'], ['cport'])['order'],
       ['status', 'version', 'schedule', 'network', 'cport', 'lan', 'cpu', 'memory', 'autostart']);
  same(sf_columns_clean(['cpu', 'memory', 'status', 'network', 'version'], [])['order'],
       ['cpu', 'memory', 'autostart', 'status', 'network', 'cport', 'lan', 'version', 'schedule']);
  same(sf_columns_clean([], [])['order'], SF_COLUMN_KEYS);
});

check('the Compose tab keeps its own column layout beside the Docker tab\'s', function () {
  same(sf_columns_clean(['cport', 'cpu', 'status'], ['lan', 'cpu'], 'compose'),
       ['order' => ['cpu', 'memory', 'autostart', 'status', 'version', 'schedule', 'network'], 'hidden' => ['cpu']]);
  same(sf_columns_save(['order' => SF_COLUMN_KEYS, 'hidden' => ['lan']]), true);
  same(sf_columns_save(['order' => SF_COMPOSE_COLUMN_KEYS, 'hidden' => ['network']], 'compose'), true);
  same(sf_columns_load()['hidden'], ['lan'], 'the Docker tab\'s, kept');
  same(sf_columns_load('compose')['hidden'], ['network']);
  same(sf_columns_save(['order' => SF_COLUMN_KEYS, 'hidden' => []]), true);
  same(sf_columns_load('compose')['hidden'], ['network'], 'the Compose tab\'s, kept');
});

/* ------------------------------------------------------------------
 * The script itself, as cron runs it, against the harness' containers
 * (cli-prepend.php). Starts from the fixtures and leaves them as found.
 * ---------------------------------------------------------------- */
$harness = dirname(__DIR__);
$wipe = function () use ($harness) {
  foreach (['containers.json', 'config/schedules.json', 'config/schedules.cron', 'notifications.log', 'run/notified'] as $f) @unlink("$harness/state/$f");
};
$cli = function (string ...$args) use ($harness): int {
  $env = 'HARNESS_LATENCY=0';
  if ($args && strpos($args[0], 'HARNESS_FAIL=') === 0) $env .= ' HARNESS_FAIL='.escapeshellarg(substr(array_shift($args), 13));
  $cmd = escapeshellarg(PHP_BINARY).' -d auto_prepend_file='.escapeshellarg("$harness/test/cli-prepend.php")
       .' '.escapeshellarg(dirname($harness).'/src/usr/local/emhttp/plugins/simple.folders/scripts/schedule.php');
  foreach ($args as $a) $cmd .= ' '.escapeshellarg($a);
  exec($env.' '.$cmd.' 2>&1', $out, $code);
  return $code;
};
$notices = function () use ($harness): array {
  return array_map(fn($l) => json_decode($l, true), array_filter(explode("\n", (string)@file_get_contents("$harness/state/notifications.log"))));
};
$state = function (string $name) use ($harness): array {
  foreach (json_decode((string)@file_get_contents("$harness/state/containers.json"), true) ?: [] as $ct) {
    if ($ct['name'] === $name) return $ct;
  }
  return [];
};

$wipe();
check('the script writes the cron lines from the saved schedules', function () use ($cli, $harness) {
  @mkdir("$harness/state/config", 0755, true);
  copy("$harness/fixtures/schedules.json", "$harness/state/config/schedules.json");
  same($cli('cron'), 0, 'exit code');
  $cron = (string)@file_get_contents("$harness/state/config/schedules.cron");
  same(substr_count($cron, "\n"), 8, 'header and seven lines');
  same(preg_match("#^0 4 \\* \\* 1,4 \\S+ -f '/usr/local/emhttp/plugins/simple.folders/scripts/schedule.php' 'restart' 'plex' > /dev/null 2>&1$#m", $cron), 1, 'plex restart line');
  same(preg_match("#^30 4 \\* \\* 0 .* 'folder-restart' 'f-ai' #m", $cron), 1, 'the AI folder\'s restart line');
  same(preg_match_all("#'update' '0[34]:00' #", $cron), 2, 'one update line at 03:00 and one at 04:00');
});

check('the script stops and starts a container for its off hours', function () use ($cli, $state) {
  same($state('ollama')['state'] ?? 'running', 'running', 'before');
  same($cli('stop', 'ollama'), 0);
  same($state('ollama')['state'], 'stopped', 'after stop');
  same($cli('start', 'ollama'), 0);
  same($state('ollama')['state'], 'running', 'after start');
  same($cli('restart', 'plex'), 0);
  same($state('plex')['state'], 'running', 'after restart');
});

check('the script updates only the containers due at that time, and only when there is an update', function () use ($cli, $state) {
  same($cli('update', '03:00'), 0);
  same($state('radarr')['update'], 0, 'radarr updated at 03:00');
  same($state('sonarr')['update'], 1, 'sonarr updates at 04:00');
  same($cli('update', '04:00'), 0);
  same($state('sonarr')['update'], 0, 'sonarr updated at 04:00');
  same($state('homeassistant')['update'], 1, 'homeassistant is not set to update itself');
});

check('the script restarts a folder\'s members, but not one it skips', function () use ($cli, $state, $notices, $harness) {
  same($cli('stop', 'ollama'), 0);
  same($cli('HARNESS_FAIL=open-webui:start', 'folder-restart', 'f-ai'), 0);
  same($state('ollama')['state'], 'stopped', 'ollama is skipped by the AI folder, so left stopped');
  same($state('open-webui')['state'], 'stopped', 'open-webui was stopped, and its start failed');
  same(array_column($notices(), 'subject'), ['open-webui in AI did not restart at 04:30']);
  same($cli('folder-start', 'f-ai'), 0, 'no off hours: skipped');
  same($state('open-webui')['state'], 'stopped');
  same($cli('start', 'ollama'), 0);
  same($cli('start', 'open-webui'), 0, 'not its own schedule, so skipped');
  @unlink("$harness/state/notifications.log");
});

check('the script sends Unraid a warning when a job fails, and nothing when it works', function () use ($cli, $state, $notices) {
  same($notices(), [], 'the jobs above all worked');
  same($cli('stop', 'ollama'), 0);
  same($cli('HARNESS_FAIL=ollama:start', 'start', 'ollama'), 0);
  same($state('ollama')['state'], 'stopped', 'the failed start changed nothing');
  same($notices(), [[
    'event'       => 'Simple Folders',
    'subject'     => 'ollama did not start again at 07:00',
    'description' => 'Docker reports it as stopped. Docker answered: Error: simulated failure on start of ollama',
    'importance'  => 'warning',
    'link'        => '/Docker',
  ]]);
  same($cli('start', 'ollama'), 0);
  same(count($notices()), 1, 'a start that works sends nothing');
});

check('the script refuses what it does not know', function () use ($cli) {
  same($cli('reboot'), 2);
  same($cli('update', 'plex'), 2);
  same($cli('restart'), 2);
  same($cli('folder-restart', '../x'), 2);
  same($cli('restart', 'nosuch'), 0, 'a name no longer scheduled is skipped, not an error');
  same($cli('update'), 0, '2026.12.07a\'s line, should cron still hold it, is 03:00');
});
$wipe();

/* ------------------------------------------------------------------ */
exec('rm -rf '.escapeshellarg($scratch));
echo "\n$passed passed, $failed failed\n";
exit($failed ? 1 : 0);
