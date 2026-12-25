<?PHP
/* simple.folders harness - a stand-in Compose Manager.
 *
 * Enough of Compose Manager Plus (?cm=plus) or the original (?cm=orig) for
 * the Compose tab to be driven against: its projects folder with made-up
 * stacks, its settings files, its endpoints (mock/plugins/compose.manager-*)
 * and its commands, which take time, print what docker compose prints and
 * change the harness's containers the way Compose would.
 *
 *   Plus      prints to a terminal, so its output redraws in place with
 *             cursor moves, as docker compose's progress does
 *   original  plain lines, as docker compose prints without a terminal
 *
 * HARNESS_FAIL="paperless:up" makes that command fail. A container marked
 * "crash" in fixtures/compose/containers.json exits again with code 1 every
 * time it is brought up.
 *
 * NOT part of the plugin package. Never shipped.
 */
require_once __DIR__.'/state.php';

function cm_dir(): string { return HARNESS_ROOT.'/state/cm'; }
function cm_root(): string { return cm_dir().'/projects'; }
function cm_plus(): bool { return HARNESS_CM === 'plus'; }

/* ------------------------------------------------------------------------
 * The projects folder, seeded on first use
 * ---------------------------------------------------------------------- */
function cm_seed(): void {
  if (HARNESS_CM === '') return;
  /* The page's first requests arrive together: one seeds, the rest wait
   * for it rather than read a half-made folder. */
  @mkdir(HARNESS_ROOT.'/state', 0755, true);
  $lock = fopen(HARNESS_ROOT.'/state/cm.lock', 'c');
  flock($lock, LOCK_EX);
  try {
    /* Marked done last, so a seed cut short is made again, not trusted. */
    if (!is_file(cm_dir().'/seeded')) {
      exec('rm -rf '.escapeshellarg(cm_dir()));
      cm_seed_now();
      touch(cm_dir().'/seeded');
    }
  } finally { flock($lock, LOCK_UN); fclose($lock); }
}

function cm_seed_now(): void {
  @mkdir(cm_root(), 0755, true);
  $plus = cm_plus();
  file_put_contents(cm_dir().'/compose.manager.cfg',
    'PROJECTS_FOLDER="'.cm_root()."\"\nHIDE_COMPOSE_FROM_DOCKER=\"false\"\nSHOW_COMPOSE_IN_HEADER_MENU=\"false\"\n");

  $file = $plus ? 'compose.yaml' : 'docker-compose.yml';
  $stacks = [
    'immich' => ['Photos', true, "services:\n  immich-server:\n    container_name: immich-server\n    image: ghcr.io/immich-app/immich-server:v2.4.1\n    ports:\n      - \"2283:2283\"\n    depends_on: [redis, database]\n  immich-machine-learning:\n    container_name: immich-machine-learning\n    image: ghcr.io/immich-app/immich-machine-learning:v2.4.1\n  redis:\n    container_name: immich-redis\n    image: docker.io/valkey/valkey:8\n  database:\n    container_name: immich-postgres\n    image: ghcr.io/immich-app/postgres:14\n",
                 "UPLOAD_LOCATION=/mnt/user/photos\nDB_PASSWORD=change-me\n"],
    'paperless' => ['Documents', true, "services:\n  broker:\n    image: docker.io/library/redis:7\n    restart: unless-stopped\n    volumes:\n      - redisdata:/data\n  db:\n    image: docker.io/library/postgres:16\n    restart: unless-stopped\n    volumes:\n      - pgdata:/var/lib/postgresql/data\n    environment:\n      POSTGRES_DB: paperless\n      POSTGRES_USER: paperless\n      POSTGRES_PASSWORD: \${DB_PASSWORD}\n  webserver:\n    image: ghcr.io/paperless-ngx/paperless-ngx:latest\n    restart: unless-stopped\n    depends_on: [db, broker, gotenberg, tika]\n    ports:\n      - \"8000:8000\"\n    env_file: .env\n  gotenberg:\n    image: docker.io/gotenberg/gotenberg:8\n    restart: unless-stopped\n  tika:\n    image: docker.io/apache/tika:latest\n    restart: unless-stopped\nvolumes:\n  redisdata:\n  pgdata:\n",
                 "DB_PASSWORD=change-me\nPAPERLESS_DBHOST=db\nPAPERLESS_REDIS=redis://broker:6379\nPAPERLESS_TIKA_ENABLED=1\nPAPERLESS_URL=https://paperless.example.org\nUSERMAP_UID=99\nUSERMAP_GID=100\n"],
    'monitoring' => ['Metrics', true, "services:\n  cadvisor:\n    image: gcr.io/cadvisor/cadvisor:v0.49.1\n  prometheus:\n    image: docker.io/prom/prometheus:v3.1.0\n    ports:\n      - \"9090:9090\"\n  grafana:\n    image: docker.io/grafana/grafana:11.4.0\n    ports:\n      - \"3000:3000\"\n", ''],
    'wiki' => ['Team wiki', false, "services:\n  app:\n    image: ghcr.io/requarks/wiki:2\n    depends_on: [db]\n  db:\n    image: docker.io/library/postgres:15\n", ''],
  ];
  foreach ($stacks as $folder => [$desc, $auto, $yaml, $env]) {
    $dir = cm_root()."/$folder";
    @mkdir($dir, 0755, true);
    file_put_contents("$dir/$file", $yaml);
    file_put_contents("$dir/name", $folder);
    file_put_contents("$dir/description", $desc);
    file_put_contents("$dir/autostart", $auto ? 'true' : 'false');
    if ($env !== '') file_put_contents("$dir/.env", $env);
  }
  /* Labels, as Compose Manager writes them. */
  file_put_contents(cm_root().'/paperless/'.($plus ? 'compose.override.yaml' : 'docker-compose.override.yml'),
    "services:\n  webserver:\n    labels:\n      \"net.unraid.docker.managed\": \"composeman\"\n      \"net.unraid.docker.webui\": \"http://[IP]:[PORT:8000]/\"\n      \"net.unraid.docker.shell\": \"bash\"\n");

  if ($plus) {
    file_put_contents(cm_root().'/paperless/webui_url', 'http://[IP]:[PORT:8000]/');
    file_put_contents(cm_dir().'/stack-order.json', json_encode([realpath(cm_root()) => ['immich', 'paperless', 'monitoring', 'wiki']], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
    $ct = fn($name, $svc, $has) => ['name' => $name, 'service' => $svc, 'hasUpdate' => $has, 'isPinned' => false, 'oneOff' => false];
    file_put_contents(cm_dir().'/update-status.json', json_encode(['version' => 1, 'stacks' => [
      'immich' => ['projectName' => 'immich', 'hasUpdate' => true, 'lastChecked' => time() - 3600, 'containers' => [
        $ct('immich-server', 'immich-server', true), $ct('immich-machine-learning', 'immich-machine-learning', false),
        $ct('immich-redis', 'redis', false), $ct('immich-postgres', 'database', false)]],
      'paperless' => ['projectName' => 'paperless', 'hasUpdate' => false, 'lastChecked' => time() - 3600, 'containers' => []],
    ]], JSON_PRETTY_PRINT));
    file_put_contents(cm_dir().'/autoupdate.json', json_encode([
      cm_root().'/paperless' => ['enabled' => true, 'schedule' => 'weekly', 'weekday' => 0, 'time' => '03:00', 'last_run' => 0],
      'defaults' => ['schedule' => 'daily', 'time' => '02:00', 'parallel_limit' => 4],
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
  }

  /* Simple Folders' own: colours and icons, and a stack schedule. */
  $config = HARNESS_ROOT.'/state/config';
  @mkdir($config, 0755, true);
  if (!is_file("$config/stacks.json")) {
    file_put_contents("$config/stacks.json", json_encode(['version' => 1, 'stacks' => [
      'immich' => ['color' => 'orange', 'icon' => ['type' => 'glyph', 'key' => 'photos']],
      'paperless' => ['color' => 'teal', 'icon' => ['type' => 'glyph', 'key' => 'documents']],
      'monitoring' => ['color' => 'blue', 'icon' => ['type' => 'glyph', 'key' => 'monitoring']],
      'wiki' => ['color' => 'violet', 'icon' => ['type' => 'glyph', 'key' => 'home']],
    ], 'order' => []], JSON_PRETTY_PRINT));
  }
  $schedules = is_file("$config/schedules.json") ? json_decode((string)file_get_contents("$config/schedules.json"), true) : null;
  if (!is_array($schedules)) $schedules = json_decode((string)file_get_contents(HARNESS_ROOT.'/fixtures/schedules.json'), true) ?: [];
  if (empty($schedules['stacks'])) {
    $schedules['stacks'] = ['paperless' => ['restart' => ['days' => [1, 4], 'time' => '04:00'], 'skip' => []]];
    file_put_contents("$config/schedules.json", json_encode($schedules, JSON_PRETTY_PRINT));
  }
}

/* A stack's folder from a path or a folder name. */
function cm_folder(string $pathOrName): string {
  return basename(rtrim($pathOrName, '/'));
}

/* The compose file of a stack folder, as each version names it. */
function cm_compose_path(string $folder): string {
  $dir = cm_root()."/$folder";
  foreach (cm_plus() ? ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'] : ['docker-compose.yml'] as $f) {
    if (is_file("$dir/$f")) return "$dir/$f";
  }
  return "$dir/".(cm_plus() ? 'compose.yaml' : 'docker-compose.yml');
}

function cm_override_path(string $folder): string {
  return cm_root()."/$folder/".(cm_plus() ? 'compose.override.yaml' : 'docker-compose.override.yml');
}

/* ------------------------------------------------------------------------
 * Commands
 * ---------------------------------------------------------------------- */

/* The harness's containers of a project, in fixture order, with whether
 * each crashes when brought up. */
function cm_members(string $project): array {
  $docker = (array)(harness_fixture()['docker'] ?? []);
  $out = [];
  foreach (harness_load() as $ct) {
    if (($ct['labels']['com.docker.compose.project'] ?? '') !== $project) continue;
    $ct['crash'] = !empty($docker[$ct['name']]['crash']);
    $out[] = $ct;
  }
  return $out;
}

/* Has a pending update, by Plus's last check. */
function cm_has_update(string $folder, string $name): bool {
  $raw = json_decode((string)@file_get_contents(cm_dir().'/update-status.json'), true);
  foreach ((array)($raw['stacks'][$folder]['containers'] ?? []) as $c) {
    if (($c['name'] ?? '') === $name) return !empty($c['hasUpdate']);
  }
  return false;
}

function cm_step(): float {
  $l = harness_latency();
  return max(0.05, $l * 0.4);
}

/* What the command prints, as timed events: [seconds, resource, phase]. */
function cm_events(string $folder, string $project, string $action): array {
  $t = 0.0; $s = cm_step();
  $ev = [];
  $members = cm_members($project);
  if ($action === 'update') {
    foreach ($members as $ct) { $ev[] = [$t, $ct['labels']['com.docker.compose.service'] ?? $ct['name'], 'Pulling', 'pull']; }
    $t += $s * 2;
    foreach ($members as $ct) { $ev[] = [$t, $ct['labels']['com.docker.compose.service'] ?? $ct['name'], 'Pulled', 'pull']; $t += $s / 2; }
  }
  $order = $action === 'stop' || $action === 'down' ? array_reverse($members) : $members;
  foreach ($order as $ct) {
    $n = $ct['name'];
    $removed = !empty($ct['removed']);
    if ($action === 'up' || $action === 'update') {
      if ($action === 'update' && !$removed && cm_has_update($folder, $n)) {
        $ev[] = [$t, $n, 'Recreate', 'ct']; $t += $s;
        $ev[] = [$t, $n, 'Recreated', 'ct']; $t += $s / 2;
        $ev[] = [$t, $n, 'Starting', 'ct']; $t += $s;
        $ev[] = [$t, $n, 'Started', 'ct'];
      } elseif ($removed) {
        $ev[] = [$t, $n, 'Creating', 'ct']; $t += $s;
        $ev[] = [$t, $n, 'Created', 'ct']; $t += $s / 2;
        $ev[] = [$t, $n, 'Starting', 'ct']; $t += $s;
        $ev[] = [$t, $n, 'Started', 'ct'];
      } elseif ($ct['state'] !== 'running') {
        $ev[] = [$t, $n, 'Starting', 'ct']; $t += $s;
        $ev[] = [$t, $n, 'Started', 'ct'];
      } else {
        $ev[] = [$t, $n, 'Running', 'ct'];
      }
    } elseif ($action === 'stop' || $action === 'down') {
      if (!$removed && $ct['state'] !== 'stopped') {
        $ev[] = [$t, $n, 'Stopping', 'ct']; $t += $s;
        $ev[] = [$t, $n, 'Stopped', 'ct'];
      }
      if ($action === 'down' && !$removed) {
        $ev[] = [$t, $n, 'Removing', 'ct']; $t += $s / 2;
        $ev[] = [$t, $n, 'Removed', 'ct'];
      }
    }
    $t += $s / 2;
  }
  if ($action === 'down') { $ev[] = [$t, $project.'_default', 'Removed', 'net']; $t += $s / 2; }
  return [$ev, $t + $s / 2];
}

/* Docker compose without a terminal: one line per event. */
function cm_plain(array $events, float $until): string {
  $out = '';
  foreach ($events as [$t, $what, $phase, $kind]) {
    if ($t > $until) break;
    $out .= $kind === 'pull' ? " $what $phase\n" : ($kind === 'net' ? " Network $what  $phase\n" : " Container $what  $phase\n");
  }
  return $out;
}

/* On a terminal: the whole block redrawn after every event, the cursor
 * moved up over the last one first. */
function cm_tty(array $events, float $until): string {
  $out = '';
  $lines = [];
  $order = [];
  $drawn = 0;
  foreach ($events as [$t, $what, $phase, $kind]) {
    if ($t > $until) break;
    $label = $kind === 'pull' ? $what : ($kind === 'net' ? "Network $what" : "Container $what");
    if (!isset($lines[$label])) $order[] = $label;
    $done = ($phase === 'Running' || !preg_match('/ing$/', $phase)) && $phase !== 'Recreate';
    $lines[$label] = ($done ? " \u{2714} " : " \u{283F} ")."$label  \x1b[34m$phase\x1b[0m";
    $total = count($order);
    $ready = count(array_filter($lines, fn($l) => strpos($l, "\u{2714}") !== false));
    $block = ["[+] Running $ready/$total"];
    foreach ($order as $l) $block[] = $lines[$l];
    if ($drawn) $out .= "\x1b[{$drawn}A";
    foreach ($block as $b) $out .= "\x1b[2K".$b."\n";
    $drawn = count($block);
  }
  return $out;
}

function cm_fails(string $folder, string $action): bool {
  return harness_should_fail($folder, $action);
}

/* What the command did to the containers, once it ended. */
function cm_apply(string $folder, string $project, string $action): void {
  $docker = (array)(harness_fixture()['docker'] ?? []);
  foreach (cm_members($project) as $ct) {
    $name = $ct['name'];
    $update = $action === 'update' && cm_has_update($folder, $name);
    harness_mutate($name, function ($c) use ($action, $update, $docker) {
      $crash = !empty($docker[$c['name']]['crash']);
      if ($action === 'up' || $action === 'update') {
        $c['removed'] = false;
        $c['state'] = $crash ? 'stopped' : 'running';
        if ($update) { $c['id'] = substr($c['id'], 0, 10).sprintf('%02d', (intval(substr($c['id'], 10)) + 1) % 100); $c['update'] = 0; }
      } elseif ($action === 'stop') {
        if ($c['state'] !== 'stopped') $c['state'] = 'stopped';
      } elseif ($action === 'down') {
        $c['state'] = 'stopped';
        $c['removed'] = true;
      }
      return $c;
    });
  }
  if ($action === 'update' && cm_plus()) {
    $file = cm_dir().'/update-status.json';
    $raw = json_decode((string)@file_get_contents($file), true);
    if (isset($raw['stacks'][$folder])) {
      $raw['stacks'][$folder]['hasUpdate'] = false;
      foreach ($raw['stacks'][$folder]['containers'] as $i => $c) $raw['stacks'][$folder]['containers'][$i]['hasUpdate'] = false;
      file_put_contents($file, json_encode($raw, JSON_PRETTY_PRINT));
    }
  }
}

/* ------------------------------------------------------------------------
 * Plus's tracked commands: one file per command under state/cm/ops
 * ---------------------------------------------------------------------- */
function cm_ops(): string { $d = cm_dir().'/ops'; @mkdir($d, 0755, true); return $d; }

function cm_op_start(string $folder, string $action): array {
  $project = $folder;
  [$events, $total] = cm_events($folder, $project, $action);
  $op = ['id' => bin2hex(random_bytes(8)), 'session' => bin2hex(random_bytes(8)), 'folder' => $folder, 'project' => $project,
         'action' => $action, 'started' => microtime(true), 'total' => $total, 'events' => $events, 'applied' => false,
         'fail' => cm_fails($folder, $action)];
  file_put_contents(cm_ops().'/'.$op['session'].'.json', json_encode($op));
  return $op;
}

function cm_op_find(string $key, string $field): ?array {
  foreach ((array)glob(cm_ops().'/*.json') as $f) {
    $op = json_decode((string)file_get_contents($f), true);
    if (is_array($op) && ($op[$field] ?? '') === $key) return $op;
  }
  return null;
}

/* Where a command is: its output so far, and whether it has ended. */
function cm_op_state(array $op): array {
  $elapsed = microtime(true) - $op['started'];
  $done = $elapsed >= $op['total'];
  $text = cm_tty($op['fail'] ? array_slice($op['events'], 0, 1) : $op['events'], $elapsed);
  if ($op['fail'] && $done) $text .= "Error response from daemon: simulated failure\n";
  if ($done && !$op['applied']) {
    if (!$op['fail']) cm_apply($op['folder'], $op['project'], $op['action']);
    $op['applied'] = true;
    file_put_contents(cm_ops().'/'.$op['session'].'.json', json_encode($op));
  }
  return ['done' => $done, 'exitCode' => $done ? ($op['fail'] ? 1 : 0) : null, 'text' => $text];
}

/* The original's own compose.sh is this, on the command line. */
function cm_run_cli(array $argv): int {
  $action = ''; $project = '';
  foreach ($argv as $a) {
    if (strpos($a, '-c') === 0) $action = substr($a, 2);
    if (strpos($a, '-p') === 0) $project = substr($a, 2);
  }
  $folder = $project;
  foreach ((array)glob(cm_root().'/*', GLOB_ONLYDIR) as $dir) {
    $name = trim((string)@file_get_contents("$dir/name")) ?: basename($dir);
    if (strtolower(str_replace(['.', ' ', '-'], '_', $name)) === $project) $folder = basename($dir);
  }
  [$events, $total] = cm_events($folder, $project, $action);
  $fail = cm_fails($folder, $action);
  $start = microtime(true);
  $printed = 0;
  foreach ($fail ? array_slice($events, 0, 1) : $events as $i => $e) {
    $wait = $e[0] - (microtime(true) - $start);
    if ($wait > 0) usleep((int)($wait * 1e6));
    $line = cm_plain([$e], INF);
    echo $line;
    $printed++;
  }
  if ($fail) { echo "Error response from daemon: simulated failure\n"; return 1; }
  $rest = $total - (microtime(true) - $start);
  if ($rest > 0) usleep((int)($rest * 1e6));
  cm_apply($folder, $project, $action);
  return 0;
}
