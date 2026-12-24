<?PHP
/* simple.folders - tests for reading Compose Manager's stacks and for the
 * docker compose commands a stack's schedule runs (lib/Compose.php).
 *
 *   php harness/test/compose.php        (run.sh runs it after schedules.php)
 *
 * A scratch projects folder for each version, a fake Plus compose_args.php
 * and a fake docker that prints its arguments: no Docker and no Compose
 * Manager needed.
 *
 * NOT part of the plugin package. Never shipped.
 */

$scratch = sys_get_temp_dir().'/sf-compose-test-'.getmypid();
define('SF_CONFIG_DIR', $scratch.'/config');
define('SF_RUN_DIR', $scratch.'/run');
define('SF_CM_DIR', $scratch.'/plugin');
define('SF_CM_CFG_DIR', $scratch.'/cm');
define('SF_CM_PLG', $scratch.'/compose.manager.plg');
define('SF_CM_LOCK_DIR', $scratch.'/locks');
define('SF_PHP', PHP_BINARY);
define('SF_DOCKER', $scratch.'/docker');

$lib = dirname(__DIR__, 2).'/src/usr/local/emhttp/plugins/simple.folders/include/lib';
require_once $lib.'/Compose.php';

$passed = 0; $failed = 0;
function check(string $name, callable $fn): void {
  global $passed, $failed;
  try { $fn(); $passed++; echo "  ok   $name\n"; }
  catch (Throwable $e) { $failed++; echo "  FAIL $name\n       ".$e->getMessage()."\n"; }
}
function same($got, $want, string $what = ''): void {
  if ($got !== $want) throw new Exception(($what ? "$what: " : '').'got '.var_export($got, true).', wanted '.var_export($want, true));
}
function put(string $path, string $text): void { @mkdir(dirname($path), 0755, true); file_put_contents($path, $text); }
function wipe(string $dir): void { exec('rm -rf '.escapeshellarg($dir)); }
function plugin(string $kind): void {
  wipe(SF_CM_DIR);
  if ($kind === 'plus') {
    put(SF_CM_DIR.'/include/Exec.php', '');
    /* Plus's own resolver, faked: what it would answer for the stack. */
    put(SF_CM_DIR.'/scripts/compose_args.php', '<?php $o = getopt("", ["compose-root:", "project:", "action:", "stack-path::"]);'
      .' echo json_encode(["result" => "success", "data" => ["projectName" => "pinned_".$o["project"], "composeFiles" => [$o["stack-path"]."/compose.yaml", $o["stack-path"]."/compose.override.yaml"],'
      .' "envFilePath" => $o["stack-path"]."/.env", "profiles" => ["web"], "useDefaultFileDiscovery" => false, "projectDirectory" => $o["stack-path"]]]);');
  } else {
    put(SF_CM_DIR.'/php/exec.php', '');
  }
}

/* A docker that prints what it was asked. */
put(SF_DOCKER, "#!/bin/sh\necho \"\$@\"\n");
chmod(SF_DOCKER, 0755);

/* ------------------------------------------------------------------ */

check('the version is told apart by its files', function () {
  plugin('plus');
  same(sf_cm_kind(), 'plus');
  plugin('original');
  same(sf_cm_kind(), 'original');
  wipe(SF_CM_DIR);
  same(sf_cm_kind(), '');
  put(SF_CM_PLG, "<!DOCTYPE PLUGIN [\n<!ENTITY name \"compose.manager\">\n<!ENTITY version     \"2026.12.04\">\n]>");
  same(sf_cm_version(), '2026.12.04');
});

check('project names: the original from its name file, Plus from its folder', function () {
  same(sf_cm_project_original('My Stack.v-2'), 'my_stack_v_2');
  same(sf_cm_project_plus(' My Stack.v-2 '), 'my_stack_v-2');
  same(sf_cm_project_plus('__'), 'compose');
});

check('Plus\'s stacks: its file names, a pinned project, icon and WebUI', function () {
  wipe(SF_CM_CFG_DIR);
  $root = SF_CM_CFG_DIR.'/projects';
  put("$root/web/compose.yml", "services:\n");
  put("$root/web/name", 'Web site');
  put("$root/web/description", "Line one\nline two");
  put("$root/web/autostart", 'true');
  put("$root/web/project_name", 'website');
  put("$root/web/icon_url", 'https://example.org/web.png');
  put("$root/web/compose.override.yml", "services: {}\n");
  put("$root/web/.env", "A=1\n");
  put("$root/nofile/name", 'nothing to run');
  put("$root/version", '1');
  $s = sf_cm_stacks('plus', $root);
  same(array_keys($s), ['web'], 'a folder with no compose file, and the version file, are not stacks');
  same($s['web']['name'], 'Web site');
  same($s['web']['project'], 'website', 'the pinned project');
  same($s['web']['autostart'], true);
  same($s['web']['compose'], "$root/web/compose.yml");
  same($s['web']['override'], "$root/web/compose.override.yml");
  same($s['web']['files'], ['.env', 'compose.override.yml', 'compose.yml']);
  same($s['web']['iconUrl'], 'https://example.org/web.png');
  same($s['web']['description'], "Line one\nline two");
});

check('the original\'s stacks: docker-compose.yml or indirect, project from the name, <br> as a line break', function () {
  wipe(SF_CM_CFG_DIR);
  $root = SF_CM_CFG_DIR.'/projects';
  put("$root/media/docker-compose.yml", "services:\n");
  put("$root/media/name", 'Media Server');
  put("$root/media/description", 'Films<br>and <b>shows</b>');
  put("$root/elsewhere/indirect", "$root/../far");
  put("$root/../far/docker-compose.yml", "services:\n");
  put("$root/plus-only/compose.yaml", "services:\n");
  $s = sf_cm_stacks('original', $root);
  same(array_keys($s), ['elsewhere', 'media'], 'only what the original lists');
  same($s['media']['project'], 'media_server');
  same($s['media']['description'], "Films\nand shows");
  same($s['elsewhere']['indirect'], "$root/../far");
  same($s['media']['iconUrl'], '', 'no icons in the original');
});

check('order: Plus\'s stack-order.json for its root; the original\'s from Simple Folders', function () {
  wipe(SF_CM_CFG_DIR);
  $root = SF_CM_CFG_DIR.'/projects';
  @mkdir($root, 0755, true);
  put(SF_CM_CFG_DIR.'/stack-order.json', json_encode([realpath($root) => ['zeta', 'gone', 'alpha'], '/other/root' => ['beta']]));
  same(sf_cm_order(['alpha', 'beta', 'Gamma', 'zeta'], 'plus', $root), ['zeta', 'alpha', 'beta', 'Gamma']);
  same(sf_cm_order(['alpha', 'beta', 'zeta'], 'original', $root, ['order' => ['beta']]), ['beta', 'alpha', 'zeta']);
});

check('Plus\'s update check and its own auto-update are read for each stack', function () {
  put(SF_CM_CFG_DIR.'/update-status.json', json_encode(['version' => 1, 'stacks' => ['web' => ['lastChecked' => 5, 'containers' => [
    ['name' => '/web-app-1', 'hasUpdate' => true], ['name' => 'web-db-1', 'hasUpdate' => true, 'isPinned' => true],
    ['name' => 'web-run-1', 'hasUpdate' => true, 'oneOff' => true]]]]]));
  same(sf_cm_updates(), ['web' => ['has' => true, 'containers' => ['web-app-1' => true, 'web-db-1' => false], 'checked' => 5]]);
  put(SF_CM_CFG_DIR.'/autoupdate.json', json_encode(['/x/web' => ['enabled' => true, 'schedule' => 'weekly', 'weekday' => 0, 'time' => '03:00'],
                                                     '/x/off' => ['enabled' => false]]));
  same(sf_cm_plus_autoupdate(['indirect' => '', 'path' => '/x/web'])['schedule'], 'weekly');
  same(sf_cm_plus_autoupdate(['indirect' => '', 'path' => '/x/off']), null, 'one switched off');
});

check('a WebUI address gets the server\'s address and its port', function () {
  same(sf_cm_webui('http://[IP]:[PORT:8000]/', '10.0.0.10'), 'http://10.0.0.10:8000/');
  same(sf_cm_webui('javascript:alert(1)', '10.0.0.10'), '');
});

check('a stack\'s look keeps a known colour and a safe icon, or none', function () {
  same(sf_stack_look_clean(['color' => 'teal', 'icon' => ['type' => 'glyph', 'key' => 'documents'], 'webui' => 'http://x/']),
       ['color' => 'teal', 'icon' => ['type' => 'glyph', 'key' => 'documents'], 'webui' => 'http://x/']);
  same(sf_stack_look_clean(['color' => 'pink', 'icon' => ['type' => 'web', 'localFile' => '../../etc/passwd'], 'webui' => 'javascript:x']),
       ['color' => 'slate', 'icon' => null, 'webui' => '']);
});

check('a schedule\'s command, with the original: its files spelled out, for some services', function () {
  plugin('original');
  wipe(SF_CM_CFG_DIR);
  $root = SF_CM_CFG_DIR.'/projects';
  put("$root/media/docker-compose.yml", "services:\n");
  put("$root/media/docker-compose.override.yml", "services: {}\n");
  put("$root/media/name", 'Media Server');
  put("$root/env/.env", "A=1\n");
  put("$root/media/envpath", "$root/env/.env");
  $s = sf_cm_stacks('original', $root)['media'];
  $r = sf_cm_compose($s, 'original', 'stop', ['web', 'db']);
  same($r['ok'], true);
  same($r['output'], "compose -p media_server -f $root/media/docker-compose.yml -f $root/media/docker-compose.override.yml --env-file $root/env/.env stop web db");
  same(sf_cm_compose($s, 'original', 'pull', [])['output'], "compose -p media_server -f $root/media/docker-compose.yml -f $root/media/docker-compose.override.yml --env-file $root/env/.env pull --ignore-buildable");
});

check('a schedule\'s command, with Plus: what Plus resolves, under Plus\'s lock', function () {
  plugin('plus');
  wipe(SF_CM_CFG_DIR);
  $root = SF_CM_CFG_DIR.'/projects';
  put("$root/web/compose.yaml", "services:\n");
  $s = sf_cm_stacks('plus', $root)['web'];
  $r = sf_cm_compose($s, 'plus', 'up', []);
  same($r['output'], "compose -p pinned_web -f $root/web/compose.yaml -f $root/web/compose.override.yaml --env-file $root/web/.env --profile web up -d");
  same(is_file(SF_CM_LOCK_DIR.'/pinned_web.lock'), true, 'Plus\'s lock file for the project');
  same(sf_cm_compose($s, 'plus', 'unknown', [])['ok'], false, 'an unknown command is refused');
});

check('a schedule\'s command says so when Plus cannot resolve the stack', function () {
  plugin('plus');
  put(SF_CM_DIR.'/scripts/compose_args.php', '<?php echo json_encode(["result" => "error", "message" => "identity unresolved"]);');
  $r = sf_cm_compose(['key' => 'web', 'name' => 'web', 'path' => SF_CM_CFG_DIR.'/projects/web'], 'plus', 'stop', []);
  same($r['ok'], false);
  same($r['output'], 'Compose Manager Plus could not resolve web: identity unresolved');
});

/* ------------------------------------------------------------------ */
wipe($scratch);
echo "\n$passed passed, $failed failed\n";
exit($failed ? 1 : 0);
