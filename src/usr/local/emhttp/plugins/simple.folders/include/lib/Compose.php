<?PHP
/* simple.folders - Compose Manager's stacks, read from disk.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * The Compose tab draws the stacks of whichever Compose Manager is
 * installed: the original (dcflachs, archived) or Compose Manager Plus
 * (mstrhakr). Both keep one folder per stack under the projects folder,
 * with small text files beside the compose file:
 *
 *   name, description, autostart        both
 *   indirect, envpath                   both: the compose files elsewhere,
 *                                       the env file to use
 *   icon_url, webui_url, project_name   Plus only
 *
 * They are read here directly rather than through Plus's own classes,
 * whose constructors write files (a missing name, its project identity).
 *
 * The two differ in ways that matter here:
 *
 *   project name   what Compose runs the stack as (-p), and so the
 *                  com.docker.compose.project label on its containers.
 *                  The original makes it from the name file; Plus from the
 *                  folder, or a name it pinned (project_name).
 *   order          Plus starts stacks one at a time in stack-order.json's
 *                  order; the original starts them all at once, so its
 *                  list order is kept here (stacks.json).
 *   updates        only Plus checks for them (update-status.json) and has
 *                  its own auto-update (autoupdate.json).
 */

require_once __DIR__.'/Paths.php';
require_once __DIR__.'/Guard.php';

/* 'plus', 'original', or '' when neither is installed. */
function sf_cm_kind(): string {
  if (is_file(SF_CM_DIR.'/include/Exec.php')) return 'plus';
  if (is_file(SF_CM_DIR.'/php/exec.php')) return 'original';
  return '';
}

/* The installed version, from the plugin file Unraid keeps on the flash. */
function sf_cm_version(): string {
  $plg = (string)@file_get_contents(SF_CM_PLG, false, null, 0, 4096);
  return preg_match('/<!ENTITY\s+version\s+"([^"]+)"/', $plg, $m) ? $m[1] : '';
}

/* Its settings over its defaults, as Unraid's parse_plugin_cfg() reads
 * them. */
function sf_cm_cfg(): array {
  $read = function (string $file): array {
    $ini = is_file($file) ? @parse_ini_file($file, false, INI_SCANNER_RAW) : false;
    return is_array($ini) ? $ini : [];
  };
  return $read(SF_CM_CFG_DIR.'/compose.manager.cfg') + $read(SF_CM_DIR.'/default.cfg');
}

function sf_cm_root(?array $cfg = null): string {
  $cfg = $cfg ?? sf_cm_cfg();
  $root = trim((string)($cfg['PROJECTS_FOLDER'] ?? ''));
  return rtrim($root !== '' ? $root : SF_CM_CFG_DIR.'/projects', '/');
}

/* Plus can hide its stacks' containers from the Docker tab; the Docker
 * tab's table follows that setting (Data.php). */
function sf_cm_hides_from_docker(?array $cfg = null): bool {
  $cfg = $cfg ?? sf_cm_cfg();
  return sf_cm_kind() === 'plus' && trim((string)($cfg['HIDE_COMPOSE_FROM_DOCKER'] ?? '')) === 'true';
}

function sf_cm_array_started(): bool {
  $var = is_file(SF_EMHTTP_VAR) ? @parse_ini_file(SF_EMHTTP_VAR) : false;
  return is_array($var) && ($var['mdState'] ?? '') === 'STARTED';
}

function sf_cm_text(string $file): string {
  return is_file($file) ? trim((string)@file_get_contents($file)) : '';
}

/* The original's project name: its sanitizeStr() over the name file. */
function sf_cm_project_original(string $name): string {
  return strtolower(str_replace(['.', ' ', '-'], '_', $name));
}

/* Plus's: its compose_manager_sanitize_project_name() over the folder. */
function sf_cm_project_plus(string $folder): string {
  $p = strtolower(trim($folder));
  $p = (string)preg_replace('/[^a-z0-9_-]/', '_', $p);
  $p = (string)preg_replace('/_+/', '_', $p);
  $p = (string)preg_replace('/-+/', '-', $p);
  $p = trim($p, '_-');
  return $p === '' ? 'compose' : $p;
}

/* The file names each version looks for. */
const SF_CM_PLUS_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];

/* A stack's main compose file, or '' when it has none. */
function sf_cm_compose_file(string $dir, string $kind): string {
  $target = $dir;
  if (is_file("$dir/indirect")) {
    $target = sf_cm_text("$dir/indirect");
    if ($kind === 'plus' && is_file($target)) return $target;
  }
  if ($kind === 'original') return is_file("$target/docker-compose.yml") ? "$target/docker-compose.yml" : '';
  foreach (SF_CM_PLUS_FILES as $name) {
    if (is_file("$target/$name")) return "$target/$name";
  }
  return '';
}

/* The override file Compose Manager writes labels to. */
function sf_cm_override_file(string $dir, string $compose, string $kind): string {
  if ($kind === 'original' || $compose === '') return "$dir/docker-compose.override.yml";
  $ext = pathinfo($compose, PATHINFO_EXTENSION) ?: 'yaml';
  $base = pathinfo($compose, PATHINFO_FILENAME);
  $mine = "$dir/$base.override.$ext";
  return is_file($mine) || !is_file("$dir/docker-compose.override.yml") ? $mine : "$dir/docker-compose.override.yml";
}

/* Where a path is, as the page shows it: under the flash's plugin folder,
 * from there; anywhere else, in full. */
function sf_cm_where(string $path): string {
  $flash = '/boot/config/plugins/';
  return strpos($path, $flash) === 0 ? substr($path, strlen($flash)) : $path;
}

/* Every stack Compose Manager holds, by folder, unordered:
 *
 *   key, name, description, path, where, project, autostart,
 *   compose (main file), override, indirect (path or ''), env (file),
 *   files (what Delete removes), iconUrl, webuiUrl (Plus)
 */
function sf_cm_stacks(?string $kind = null, ?string $root = null): array {
  $kind = $kind ?? sf_cm_kind();
  if ($kind === '') return [];
  $root = $root ?? sf_cm_root();
  if (!is_dir($root)) return [];

  $out = [];
  foreach ((array)@scandir($root) as $folder) {
    $folder = (string)$folder;
    if ($folder === '' || $folder[0] === '.' || $folder === 'version') continue;
    $dir = "$root/$folder";
    if (!is_dir($dir)) continue;

    $compose = sf_cm_compose_file($dir, $kind);
    $indirect = is_file("$dir/indirect") ? sf_cm_text("$dir/indirect") : '';
    /* What each lists: the original any folder with its compose file or
     * an indirect one; Plus only one whose compose file it can find. */
    if ($kind === 'original' ? (!is_file("$dir/docker-compose.yml") && $indirect === '') : $compose === '') continue;

    $name = sf_cm_text("$dir/name") ?: $folder;
    $project = $kind === 'original' ? sf_cm_project_original($name) : '';
    if ($kind === 'plus') {
      $pin = sf_cm_text("$dir/project_name");
      $project = preg_match('/^[a-z0-9][a-z0-9_-]*$/', $pin) ? $pin : sf_cm_project_plus($folder);
    }

    $envpath = sf_cm_text("$dir/envpath");
    if ($envpath !== '' && $envpath[0] !== '/') $envpath = "$dir/$envpath";
    $override = sf_cm_override_file($dir, $compose, $kind);

    $files = [];
    foreach ((array)@scandir($dir) as $f) {
      $f = (string)$f;
      if ($f === '.' || $f === '..') continue;
      if (preg_match('/(^|[.-])compose[^\/]*\.ya?ml$/i', $f) || $f === '.env') $files[] = $f;
    }
    natcasesort($files);

    $out[$folder] = [
      'key'         => $folder,
      'name'        => $name,
      'description' => sf_cm_description(sf_cm_text("$dir/description"), $kind),
      'path'        => $dir,
      'where'       => sf_cm_where($dir),
      'project'     => $project,
      'autostart'   => sf_cm_text("$dir/autostart") === 'true',
      'compose'     => $compose,
      'override'    => $override,
      'indirect'    => $indirect,
      'env'         => $envpath !== '' ? $envpath : ($compose !== '' ? dirname($compose).'/.env' : "$dir/.env"),
      'files'       => array_values($files),
      'iconUrl'     => $kind === 'plus' ? sf_cm_text("$dir/icon_url") : '',
      'webuiUrl'    => $kind === 'plus' ? sf_cm_text("$dir/webui_url") : '',
    ];
  }
  return $out;
}

/* The original stores a description with <br> for its line breaks and
 * prints it as HTML; this page shows text. */
function sf_cm_description(string $raw, string $kind): string {
  if ($kind === 'original') {
    $raw = (string)preg_replace('#<br\s*/?>#i', "\n", $raw);
    $raw = html_entity_decode(strip_tags($raw), ENT_QUOTES);
  }
  return trim($raw);
}

/* The stacks' keys in start order (Plus) or list order (the original):
 * those placed first, the rest after them by name. */
function sf_cm_order(array $keys, string $kind, ?string $root = null, ?array $looks = null): array {
  $placed = [];
  if ($kind === 'plus') {
    $root = $root ?? sf_cm_root();
    $json = json_decode((string)@file_get_contents(SF_CM_CFG_DIR.'/stack-order.json'), true);
    $real = realpath($root) ?: $root;
    $placed = is_array($json) && is_array($json[$real] ?? null) ? $json[$real] : [];
  } else {
    $placed = ($looks ?? sf_stack_looks_load())['order'];
  }
  $out = [];
  foreach ($placed as $k) {
    if (is_string($k) && in_array($k, $keys, true) && !in_array($k, $out, true)) $out[] = $k;
  }
  $rest = array_values(array_diff($keys, $out));
  natcasesort($rest);
  return array_merge($out, array_values($rest));
}

/* Plus's last update check: [folder => ['has' => bool, 'containers' =>
 * [name => bool]]]. A pinned image or a one-off container has none. */
function sf_cm_updates(): array {
  $raw = json_decode((string)@file_get_contents(SF_CM_CFG_DIR.'/update-status.json'), true);
  if (!is_array($raw)) return [];
  $stacks = isset($raw['version']) ? ($raw['stacks'] ?? []) : $raw;
  $out = [];
  foreach ((array)$stacks as $folder => $s) {
    if (!is_array($s)) continue;
    $cts = [];
    foreach ((array)($s['containers'] ?? []) as $c) {
      if (!is_array($c) || empty($c['name']) || !empty($c['oneOff'])) continue;
      $cts[ltrim((string)$c['name'], '/')] = !empty($c['hasUpdate']) && empty($c['isPinned']);
    }
    $out[(string)$folder] = ['has' => in_array(true, $cts, true), 'containers' => $cts,
                             'checked' => (int)($s['lastChecked'] ?? 0)];
  }
  return $out;
}

/* Plus's own auto-update for a stack, when it is on: keyed by the folder
 * its compose files are in. */
function sf_cm_plus_autoupdate(array $stack): ?array {
  static $map = null;
  if ($map === null) {
    $map = json_decode((string)@file_get_contents(SF_CM_CFG_DIR.'/autoupdate.json'), true);
    if (!is_array($map)) $map = [];
  }
  $source = $stack['indirect'] !== '' ? (is_file($stack['indirect']) ? dirname($stack['indirect']) : $stack['indirect']) : $stack['path'];
  foreach ([$source, rtrim($source, '/').'/'] as $k) {
    $e = $map[$k] ?? null;
    if (is_array($e) && !empty($e['enabled'])) {
      return [
        'source'   => $k,
        'schedule' => in_array($e['schedule'] ?? '', ['daily', 'weekly', 'monthly'], true) ? $e['schedule'] : 'daily',
        'time'     => preg_match('/^\d\d:\d\d$/', (string)($e['time'] ?? '')) ? $e['time'] : '',
        'weekday'  => (int)($e['weekday'] ?? 0),
        'monthday' => (int)($e['monthday'] ?? 1),
      ];
    }
  }
  return null;
}

/* A WebUI address as Unraid writes them: [IP] is the server, [PORT:n]
 * the port. */
function sf_cm_webui(string $url, string $host): string {
  $url = str_replace('[IP]', $host, $url);
  $url = (string)preg_replace('/\[PORT:(\d+)\]/', '$1', $url);
  return sf_link_url_ok($url) ? $url : '';
}

function sf_link_url_ok(string $url): bool {
  $scheme = strtolower((string)parse_url($url, PHP_URL_SCHEME));
  return ($scheme === 'http' || $scheme === 'https') && (string)parse_url($url, PHP_URL_HOST) !== '';
}

/* ------------------------------------------------------------------------
 * stacks.json: what Simple Folders keeps about a stack
 *
 *   { "version": 1,
 *     "stacks": { "<folder>": { "color": "teal",
 *                               "icon": { "type": "glyph", "key": "documents" },
 *                               "webui": "http://..." } },
 *     "order": ["<folder>", ...] }
 *
 * The icon has the folder editor's shape (lib/Store.php). WebUI and order
 * only matter with the original, which has neither.
 * ---------------------------------------------------------------------- */
function sf_stack_looks_load(): array {
  $raw = is_file(SF_STACKS) ? json_decode((string)@file_get_contents(SF_STACKS), true) : null;
  $out = ['stacks' => [], 'order' => []];
  if (!is_array($raw)) return $out;
  foreach ((array)($raw['stacks'] ?? []) as $key => $look) {
    if (!is_array($look)) continue;
    try { $key = sf_clean_stack_key((string)$key); } catch (InvalidArgumentException $e) { continue; }
    $out['stacks'][$key] = sf_stack_look_clean($look);
  }
  foreach ((array)($raw['order'] ?? []) as $key) {
    if (is_string($key) && !in_array($key, $out['order'], true)) $out['order'][] = $key;
  }
  return $out;
}

function sf_stack_looks_save(array $looks): bool {
  sf_ensure_dirs();
  $payload = json_encode(['version' => 1, 'stacks' => (object)$looks['stacks'], 'order' => array_values($looks['order'])],
                         JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
  return sf_write_atomic(SF_STACKS, $payload."\n");
}

function sf_stack_look_clean(array $look): array {
  $icon = is_array($look['icon'] ?? null) ? $look['icon'] : [];
  $type = in_array($icon['type'] ?? '', ['glyph', 'web', 'container'], true) ? $icon['type'] : '';
  $clean = [];
  if ($type === 'glyph' && preg_match('/^[a-z0-9-]{1,32}$/', (string)($icon['key'] ?? ''))) {
    $clean = ['type' => 'glyph', 'key' => $icon['key']];
  } elseif ($type === 'web' && preg_match('/^[A-Za-z0-9._-]{1,128}$/', (string)($icon['localFile'] ?? ''))) {
    $clean = ['type' => 'web', 'localFile' => $icon['localFile'],
              'url' => sf_link_url_ok((string)($icon['url'] ?? '')) ? (string)$icon['url'] : ''];
  } elseif ($type === 'container' && preg_match('#^[a-zA-Z0-9][a-zA-Z0-9_.-]*$#', (string)($icon['name'] ?? ''))) {
    $clean = ['type' => 'container', 'name' => $icon['name']];
  }
  $webui = trim((string)($look['webui'] ?? ''));
  return [
    'color' => sf_clean_color((string)($look['color'] ?? '')),
    'icon'  => $clean ?: null,
    'webui' => $webui !== '' && strlen($webui) <= 2048 && preg_match('#^https?://#i', $webui) ? $webui : '',
  ];
}

/* ------------------------------------------------------------------------
 * The stacks with their containers, as the Compose tab draws them
 * ---------------------------------------------------------------------- */

/* $containers is sf_containers(). Returns ['stacks' => [...] in order,
 * 'outside' => [...], 'containers' => [...the ones in either]]. */
function sf_cm_assemble(array $containers, string $kind, string $host = ''): array {
  $cfg = sf_cm_cfg();
  $root = sf_cm_root($cfg);
  $disk = sf_cm_stacks($kind, $root);
  $looks = sf_stack_looks_load();
  $updates = $kind === 'plus' ? sf_cm_updates() : [];

  $byProject = [];
  foreach ($containers as $ct) {
    $project = (string)($ct['labels']['com.docker.compose.project'] ?? '');
    if ($project === '') continue;
    $ct['service'] = (string)($ct['labels']['com.docker.compose.service'] ?? '');
    $ct['composeUpdate'] = 0;
    $byProject[$project][] = $ct;
  }

  $byName = [];
  $stacks = [];
  foreach (sf_cm_order(array_keys($disk), $kind, $root, $looks) as $key) {
    $s = $disk[$key];
    $cts = sf_cm_sort_members($byProject[$s['project']] ?? []);
    unset($byProject[$s['project']]);
    $up = $updates[$key]['containers'] ?? [];
    foreach ($cts as $ct) {
      $ct['composeUpdate'] = !empty($up[$ct['name']]) ? 1 : 0;
      $byName[$ct['name']] = $ct;
    }

    $look = $looks['stacks'][$key] ?? null;
    $icon = $look['icon'] ?? null;
    if (!$icon && $s['iconUrl'] !== '') {
      $icon = ['type' => 'url', 'url' => '/plugins/compose.manager/IconCache.php?src='.rawurlencode($s['iconUrl'])];
    }
    $webuiRaw = $kind === 'plus' ? $s['webuiUrl'] : ($look['webui'] ?? '');

    $stacks[] = [
      'key'         => $key,
      'managed'     => true,
      'name'        => $s['name'],
      'description' => $s['description'],
      'path'        => $s['path'],
      'where'       => $s['where'],
      'project'     => $s['project'],
      'autostart'   => $s['autostart'],
      'indirect'    => $s['indirect'],
      'composeFile' => $s['compose'],
      'files'       => $s['files'],
      'color'       => $look['color'] ?? 'slate',
      'icon'        => $icon,
      'ownIcon'     => $look['icon'] ?? null,
      'iconUrl'     => $s['iconUrl'],
      'webui'       => $webuiRaw !== '' ? sf_cm_webui($webuiRaw, $host) : '',
      'webuiRaw'    => $webuiRaw,
      'containers'  => array_column($cts, 'name'),
      'checked'     => $updates[$key]['checked'] ?? 0,
      'plusUpdate'  => $kind === 'plus' ? sf_cm_plus_autoupdate($s) : null,
    ];
  }

  /* Containers of a Compose project no stack here runs: started by hand,
   * or by another tool. Listed read-only, by project. */
  ksort($byProject, SORT_NATURAL | SORT_FLAG_CASE);
  $outside = [];
  foreach ($byProject as $project => $cts) {
    $cts = sf_cm_sort_members($cts);
    foreach ($cts as $ct) $byName[$ct['name']] = $ct;
    $outside[] = [
      'key'        => 'outside:'.$project,
      'managed'    => false,
      'name'       => (string)$project,
      'project'    => (string)$project,
      'color'      => 'slate',
      'icon'       => null,
      'webui'      => '',
      'containers' => array_column($cts, 'name'),
    ];
  }

  return ['stacks' => $stacks, 'outside' => $outside, 'containers' => array_values($byName), 'hide' => sf_cm_hides_from_docker($cfg)];
}

/* A stack's containers by service, then by name ("db-1", "db-2"). */
function sf_cm_sort_members(array $cts): array {
  usort($cts, fn($a, $b) => strnatcasecmp($a['service'] ?? '', $b['service'] ?? '') ?: strnatcasecmp($a['name'], $b['name']));
  return $cts;
}

/* Names of the containers Compose Manager's stacks run, for the Docker
 * tab when Plus hides them there: as Plus's own filter does, only the
 * stacks it holds. */
function sf_cm_managed_names(array $containers): array {
  $projects = array_column(sf_cm_stacks(), 'project');
  $names = [];
  foreach ($containers as $ct) {
    $project = (string)($ct['labels']['com.docker.compose.project'] ?? '');
    if ($project !== '' && in_array($project, $projects, true)) $names[] = $ct['name'];
  }
  return $names;
}

/* ------------------------------------------------------------------------
 * Running a stack's command
 *
 * From the page, Compose Manager Plus runs its own commands: the page
 * calls its endpoints and follows its receipts (compose-actions.js). The
 * original has nothing to follow - it runs a command as the child of a
 * terminal window - so for it this runs the same compose.sh with the same
 * arguments its page would (its compose_util.php), output to a file the
 * page reads.
 *
 * A schedule runs from cron, with no page, and may act on some of a
 * stack's containers only. Neither compose.sh takes services, so it runs
 * docker compose itself, with the files and project name Compose Manager
 * would use; with Plus under Plus's own lock for that project.
 * ---------------------------------------------------------------------- */

/* The original's compose.sh arguments for one of its stacks. */
function sf_cm_original_args(array $stack, string $action): array {
  $args = [SF_CM_DIR.'/scripts/compose.sh', '-c'.$action, '-p'.$stack['project']];
  $args[] = $stack['indirect'] !== '' ? '-d'.$stack['indirect'] : '-f'.$stack['path'].'/docker-compose.yml';
  if (is_file($stack['path'].'/docker-compose.override.yml')) $args[] = '-f'.$stack['path'].'/docker-compose.override.yml';
  $env = sf_cm_text($stack['path'].'/envpath');
  if ($env !== '') $args[] = '-e'.$env;
  return $args;
}

/* Jobs started from the page, for the original: one folder each under the
 * run directory, holding the output and, once it ends, the exit code. */
function sf_cm_job_dir(string $id): string {
  return SF_RUN_DIR.'/compose-'.$id;
}

function sf_cm_job_start(array $stack, string $action): string {
  if (!in_array($action, ['up', 'down', 'stop', 'update'], true)) throw new InvalidArgumentException('Unknown command: '.$action);
  if (!sf_cm_array_started()) throw new RuntimeException('The array is not started');
  sf_ensure_dirs();
  sf_cm_job_sweep();
  $id = bin2hex(random_bytes(8));
  $dir = sf_cm_job_dir($id);
  if (!@mkdir($dir, 0700, true)) throw new RuntimeException('Could not create '.$dir);

  $cmd = implode(' ', array_map('escapeshellarg', sf_cm_original_args($stack, $action)));
  $log = escapeshellarg("$dir/output");
  $exit = escapeshellarg("$dir/exit");
  $script = "$cmd > $log 2>&1; echo \$? > $exit";
  exec('nohup sh -c '.escapeshellarg($script).' > /dev/null 2>&1 &');
  @file_put_contents("$dir/stack", $stack['key']);
  return $id;
}

/* { state: running|done, exitCode, output } */
function sf_cm_job_state(string $id): array {
  if (!preg_match('/^[0-9a-f]{16}$/', $id)) throw new InvalidArgumentException('Unknown job');
  $dir = sf_cm_job_dir($id);
  if (!is_dir($dir)) throw new InvalidArgumentException('That job is gone');
  $exit = is_file("$dir/exit") ? trim((string)@file_get_contents("$dir/exit")) : '';
  $output = (string)@file_get_contents("$dir/output", false, null, 0, 1048576);
  return ['state' => $exit === '' ? 'running' : 'done', 'exitCode' => $exit === '' ? null : (int)$exit, 'output' => $output];
}

/* Jobs older than a day are gone. */
function sf_cm_job_sweep(): void {
  foreach ((array)glob(SF_RUN_DIR.'/compose-*', GLOB_ONLYDIR) as $dir) {
    if (@filemtime($dir) < time() - 86400) {
      foreach ((array)glob("$dir/*") as $f) @unlink($f);
      @rmdir($dir);
    }
  }
}

/* How docker compose is told which files and project a stack is: the
 * arguments before its command. */
function sf_cm_compose_base(array $stack, string $kind, string $action): array {
  if ($kind === 'plus') {
    $cmd = escapeshellarg(SF_PHP).' '.escapeshellarg(SF_CM_DIR.'/scripts/compose_args.php')
         .' --compose-root='.escapeshellarg(dirname($stack['path']))
         .' --project='.escapeshellarg($stack['key'])
         .' --action='.escapeshellarg($action)
         .' --stack-path='.escapeshellarg($stack['path']);
    exec($cmd.' 2>/dev/null', $out, $code);
    $res = json_decode(implode("\n", $out), true);
    if (!is_array($res) || ($res['result'] ?? '') !== 'success') {
      throw new RuntimeException('Compose Manager Plus could not resolve '.$stack['name'].': '.($res['message'] ?? 'no answer'));
    }
    $d = $res['data'];
    $base = ['-p', (string)$d['projectName']];
    if (!empty($d['useDefaultFileDiscovery'])) {
      $base[] = '--project-directory'; $base[] = (string)$d['projectDirectory'];
    } else {
      foreach ((array)($d['composeFiles'] ?? []) as $f) { $base[] = '-f'; $base[] = (string)$f; }
    }
    if (!empty($d['envFilePath'])) { $base[] = '--env-file'; $base[] = (string)$d['envFilePath']; }
    foreach ((array)($d['profiles'] ?? []) as $p) { $base[] = '--profile'; $base[] = (string)$p; }
    return $base;
  }

  /* The original's compose.sh, spelled out. */
  $base = ['-p', $stack['project']];
  if ($stack['indirect'] !== '') {
    $found = (array)glob(rtrim($stack['indirect'], '/').'/*compose*.yml');
    sort($found);
    foreach ($found as $f) { $base[] = '-f'; $base[] = (string)$f; }
  } else {
    $base[] = '-f'; $base[] = $stack['path'].'/docker-compose.yml';
  }
  if (is_file($stack['path'].'/docker-compose.override.yml')) { $base[] = '-f'; $base[] = $stack['path'].'/docker-compose.override.yml'; }
  $env = sf_cm_text($stack['path'].'/envpath');
  if ($env !== '' && is_file($env)) { $base[] = '--env-file'; $base[] = $env; }
  return $base;
}

/* Runs one command for a stack, or for some of its services, and waits.
 * action: stop | start | restart | pull | up. */
function sf_cm_compose(array $stack, string $kind, string $action, array $services): array {
  $verbs = ['stop' => ['stop'], 'start' => ['start'], 'restart' => ['restart'],
            'pull' => ['pull', '--ignore-buildable'], 'up' => ['up', '-d']];
  if (!isset($verbs[$action])) return ['ok' => false, 'output' => 'unknown command '.$action];
  try {
    $base = sf_cm_compose_base($stack, $kind, $action === 'start' || $action === 'restart' ? 'up' : $action);
  } catch (RuntimeException $e) {
    return ['ok' => false, 'output' => $e->getMessage()];
  }

  $argv = array_merge([SF_DOCKER, 'compose'], $base, $verbs[$action], $services);
  $cmd = implode(' ', array_map('escapeshellarg', $argv));

  /* Plus's compose.sh holds this lock while it changes the stack; wait
   * for it as its own commands do, up to ten minutes. */
  $lock = null;
  if ($kind === 'plus') {
    @mkdir(SF_CM_LOCK_DIR, 0755, true);
    $project = $base[1];
    $lock = @fopen(SF_CM_LOCK_DIR.'/'.$project.'.lock', 'c');
    $until = time() + 600;
    while ($lock && !flock($lock, LOCK_EX | LOCK_NB)) {
      if (time() > $until) { fclose($lock); return ['ok' => false, 'output' => 'Compose Manager Plus held the stack for ten minutes']; }
      sleep(2);
    }
  }
  exec('HOME=/root '.$cmd.' 2>&1', $out, $code);
  if ($lock) { flock($lock, LOCK_UN); fclose($lock); }
  return ['ok' => $code === 0, 'output' => implode("\n", $out)];
}
