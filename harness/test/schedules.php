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

check('a schedule is stored in one shape', function () {
  same(sf_schedule_normalise([
    'restart' => ['days' => [4, 1, 4, 9, 0], 'time' => '04:00'],
    'off'     => ['stop' => '01:00', 'start' => '07:00'],
    'update'  => 'true',
  ]), [
    'restart' => ['days' => [1, 4], 'time' => '04:00'],
    'off'     => ['stop' => '01:00', 'start' => '07:00'],
    'update'  => true,
  ]);
});

check('nothing on is no schedule, and no day picked is no restart', function () {
  same(sf_schedule_normalise(['restart' => null, 'off' => null, 'update' => false]), null);
  same(sf_schedule_normalise(['restart' => ['days' => [], 'time' => '04:00']]), null);
  same(sf_schedule_normalise(['update' => true]), ['update' => true]);
});

check('bad times are refused', function () {
  throws(fn() => sf_schedule_normalise(['restart' => ['days' => [1], 'time' => '24:00']]), '24:00');
  throws(fn() => sf_schedule_normalise(['restart' => ['days' => [1], 'time' => '4:00']]), '4:00');
  throws(fn() => sf_schedule_normalise(['off' => ['stop' => '01:00', 'start' => '']]), 'an empty start');
  throws(fn() => sf_schedule_normalise(['off' => ['stop' => '01:00', 'start' => '01:00']]), 'the same stop and start');
});

check('a loaded map drops what it cannot use', function () {
  same(sf_schedules_clean([
    'plex'      => ['update' => true],
    '../etc'    => ['update' => true],
    'radarr'    => ['restart' => ['days' => [1], 'time' => 'noon']],
    'nothing'   => [],
  ]), ['plex' => ['update' => true]]);
});

check('cron lines: restart days, Sunday as 0, every day as *', function () use ($CMD) {
  same(sf_schedules_cron_text([
    'plex'          => ['restart' => ['days' => [1, 4], 'time' => '04:00']],
    'homeassistant' => ['restart' => ['days' => [1, 2, 3, 4, 5, 6, 7], 'time' => '05:30']],
    'redis'         => ['restart' => ['days' => [6, 7], 'time' => '23:05']],
  ]),
    "# Generated Simple Folders container schedules:\n".
    "0 4 * * 1,4 $CMD 'restart' 'plex' > /dev/null 2>&1\n".
    "30 5 * * * $CMD 'restart' 'homeassistant' > /dev/null 2>&1\n".
    "5 23 * * 0,6 $CMD 'restart' 'redis' > /dev/null 2>&1\n");
});

check('cron lines: off hours stop and start every day, one line for every auto-update', function () use ($CMD) {
  same(sf_schedules_cron_text([
    'ollama' => ['off' => ['stop' => '01:00', 'start' => '07:00']],
    'plex'   => ['update' => true],
    'sonarr' => ['update' => true],
  ]),
    "# Generated Simple Folders container schedules:\n".
    "0 1 * * * $CMD 'stop' 'ollama' > /dev/null 2>&1\n".
    "0 7 * * * $CMD 'start' 'ollama' > /dev/null 2>&1\n".
    "0 3 * * * $CMD 'update' > /dev/null 2>&1\n");
  same(sf_schedules_cron_text([]), '');
});

check('saving writes the schedules and the cron file; nothing left removes it', function () {
  same(sf_schedules_save(['plex' => ['update' => true]]), true);
  same(sf_schedules_load(), ['plex' => ['update' => true]]);
  same(is_file(SF_SCHEDULES_CRON), true, 'cron file after a save');
  same(sf_schedules_save([]), true);
  same(is_file(SF_SCHEDULES_CRON), false, 'cron file with nothing scheduled');
  same(json_decode(file_get_contents(SF_SCHEDULES), true), ['version' => 1, 'containers' => []]);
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

/* A fake server: containers by name, and Docker calls that change them.
 * Containers named in $fail do not change. */
function fake(array $cts, array $fail = []): object {
  $f = new stdClass;
  $f->cts = $cts;
  $f->calls = [];
  $f->log = [];
  $f->notes = [];
  $f->io = [
    'containers' => function () use ($f) { return $f->cts; },
    'docker' => function ($action, $id) use ($f, $fail) {
      $f->calls[] = "$action $id";
      foreach ($f->cts as $n => $ct) {
        if ($ct['id'] !== $id) continue;
        if (in_array($n, $fail, true)) return 'refused';
        $f->cts[$n]['state'] = $action === 'stop' ? 'stopped' : 'running';
      }
      return true;
    },
    'check' => function () use ($f) { $f->calls[] = 'check'; },
    'update' => function ($names) use ($f, $fail) {
      $f->calls[] = 'update '.implode(',', $names);
      foreach ($names as $n) if (!in_array($n, $fail, true)) $f->cts[$n]['update'] = 0;
    },
    'notify' => function ($subject, $text) use ($f) { $f->notes[] = [$subject, $text]; },
    'log' => function ($line) use ($f) { $f->log[] = $line; },
  ];
  return $f;
}

check('restart, stop and start reach Docker and say what happened', function () {
  $cts = ['plex' => ['id' => 'a1', 'state' => 'running'], 'ollama' => ['id' => 'b2', 'state' => 'running']];
  $s = ['plex' => ['restart' => ['days' => [1], 'time' => '04:00']], 'ollama' => ['off' => ['stop' => '01:00', 'start' => '07:00']]];
  $f = fake($cts);
  same(sf_schedule_run('restart', 'plex', $s, $f->io), ['plex restarted']);
  same(sf_schedule_run('stop', 'ollama', $s, $f->io), ['ollama stopped for its off hours']);
  same(sf_schedule_run('start', 'ollama', $s, $f->io), ['ollama started after its off hours']);
  same($f->calls, ['restart a1', 'stop b2', 'start b2']);
  same(count($f->log), 3, 'every outcome is logged');
  same($f->notes, [], 'nothing is sent when a job works');
});

check('a job that is not due anything leaves the container alone', function () {
  $f = fake(['plex' => ['id' => 'a1', 'state' => 'stopped']]);
  $s = ['plex' => ['restart' => ['days' => [1], 'time' => '04:00']]];
  same(sf_schedule_run('restart', 'plex', $s, $f->io), ['restart plex: not running, so not restarted']);
  same(sf_schedule_run('restart', 'gone', $s, $f->io), ['restart gone: no longer scheduled, skipped']);
  same($f->calls, []);
  same($f->notes, [], 'a job with nothing to do is not a failure');
});

check('a failed job sends one notification, naming the container, the action and what Docker said', function () {
  $s = [
    'plex'   => ['restart' => ['days' => [1], 'time' => '04:00'], 'off' => ['stop' => '01:00', 'start' => '07:00']],
    'ollama' => ['off' => ['stop' => '01:00', 'start' => '08:00']],
  ];
  $f = fake(['plex' => ['id' => 'a1', 'state' => 'running'], 'ollama' => ['id' => 'b2', 'state' => 'stopped']], ['plex', 'ollama']);
  same(sf_schedule_run('stop', 'plex', $s, $f->io), ['stop plex failed: it is running']);
  same(sf_schedule_run('restart', 'plex', $s, $f->io), ['restart plex failed: it is running']);
  same(sf_schedule_run('start', 'ollama', $s, $f->io), ['start ollama failed: it is stopped']);
  same($f->notes, [
    ['plex did not stop for its off hours at 01:00', 'Docker reports it as running. Docker answered: refused'],
    ['plex did not restart at 04:00', 'Docker reports it as running. Docker answered: refused'],
    ['ollama did not start again at 08:00', 'Docker reports it as stopped. Docker answered: refused'],
  ]);
});

check('what Docker answered goes into the notice only when it is an error', function () {
  same(sf_schedule_answer(204), '');
  same(sf_schedule_answer(true), '');
  same(sf_schedule_answer(null), '');
  same(sf_schedule_answer(500), 'HTTP 500');
  same(sf_schedule_answer(' no such container '), 'no such container');
});

check('auto-update checks first and updates only what has a new version', function () {
  $cts = [
    'plex'   => ['id' => 'a1', 'state' => 'running', 'update' => 1],
    'sonarr' => ['id' => 'b2', 'state' => 'running', 'update' => 0],
    'radarr' => ['id' => 'c3', 'state' => 'stopped', 'update' => 1],
    'redis'  => ['id' => 'd4', 'state' => 'running', 'update' => 1],
  ];
  $s = ['plex' => ['update' => true], 'sonarr' => ['update' => true], 'radarr' => ['update' => true]];
  $f = fake($cts, ['radarr']);
  same(sf_schedule_run('update', null, $s, $f->io), ['auto-update: plex updated', 'auto-update: radarr failed, its new version did not install']);
  same($f->calls, ['check', 'update plex,radarr']);
  same($f->notes, [['radarr did not update at 03:00', 'radarr: its new version did not install.']]);

  $f = fake(['sonarr' => ['id' => 'b2', 'state' => 'running', 'update' => 0]]);
  same(sf_schedule_run('update', null, ['sonarr' => ['update' => true]], $f->io), ['auto-update: sonarr up to date']);
  same($f->calls, ['check']);
  same(sf_schedule_run('update', null, [], $f->io), ['auto-update: no container is set to update itself']);
  same($f->notes, [], 'nothing is sent when there was nothing to update');
});

check('one notification for an update run, however many containers failed in it', function () {
  $cts = [
    'plex'   => ['id' => 'a1', 'state' => 'running', 'update' => 1],
    'radarr' => ['id' => 'c3', 'state' => 'running', 'update' => 1],
  ];
  $f = fake($cts, ['plex', 'radarr']);
  $f->io['update'] = function ($names) use ($f) { unset($f->cts['plex']); };
  sf_schedule_run('update', null, ['plex' => ['update' => true], 'radarr' => ['update' => true]], $f->io);
  same($f->notes, [['2 containers did not update at 03:00', 'plex: missing after its update. radarr: its new version did not install.']]);
});

check('a saved column layout gets the Schedule column after Version', function () {
  same(sf_columns_clean(['status', 'version', 'network', 'cport', 'lan', 'cpu', 'memory', 'autostart'], ['cport'])['order'],
       ['status', 'version', 'schedule', 'network', 'cport', 'lan', 'cpu', 'memory', 'autostart']);
  same(sf_columns_clean(['cpu', 'memory', 'status', 'network', 'version'], [])['order'],
       ['cpu', 'memory', 'autostart', 'status', 'network', 'cport', 'lan', 'version', 'schedule']);
  same(sf_columns_clean([], [])['order'], SF_COLUMN_KEYS);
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
  same(substr_count($cron, "\n"), 6, 'header and five lines');
  same(preg_match("#^0 4 \\* \\* 1,4 \\S+ -f '/usr/local/emhttp/plugins/simple.folders/scripts/schedule.php' 'restart' 'plex' > /dev/null 2>&1$#m", $cron), 1, 'plex restart line');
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

check('the script updates only the containers set to, and only when there is an update', function () use ($cli, $state) {
  same($cli('update'), 0);
  same($state('sonarr')['update'], 0, 'sonarr updated');
  same($state('radarr')['update'], 0, 'radarr updated');
  same($state('homeassistant')['update'], 1, 'homeassistant is not set to update itself');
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
  same($cli('restart', 'nosuch'), 0, 'a name no longer scheduled is skipped, not an error');
});
$wipe();

/* ------------------------------------------------------------------ */
exec('rm -rf '.escapeshellarg($scratch));
echo "\n$passed passed, $failed failed\n";
exit($failed ? 1 : 0);
