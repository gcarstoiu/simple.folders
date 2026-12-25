<?PHP
/* simple.folders harness - Compose Manager Plus's include/Exec.php, the
 * actions the Compose tab calls. Answers as Plus does (text, or JSON as
 * text). NOT part of the plugin package. */
require_once dirname(__DIR__, 3).'/cm.php';
header('Content-Type: text/html');

$action = $_POST['action'] ?? '';
$script = basename(trim((string)($_POST['script'] ?? '')));
$dir = cm_root()."/$script";
$out = function ($data) { echo json_encode($data, JSON_UNESCAPED_SLASHES); exit; };
$read = fn($f) => is_file($f) ? (string)file_get_contents($f) : '';

if (in_array($action, ['getYml', 'getEnv', 'getOverride', 'saveYml', 'saveEnv', 'saveOverride', 'changeName', 'changeDesc',
                       'getStackSettings', 'setStackSettings', 'updateAutostart', 'checkStackUpdates'], true) && !is_dir($dir)) {
  $out(['result' => 'error', 'message' => 'Stack not found.']);
}

switch ($action) {
  case 'getYml':      $f = cm_compose_path($script); $out(['result' => 'success', 'fileName' => $f, 'content' => $read($f), 'revision' => 'r']);
  case 'getEnv':      $f = "$dir/.env"; $out(['result' => 'success', 'fileName' => $f, 'content' => $read($f), 'revision' => 'r']);
  case 'getOverride': $f = cm_override_path($script); $out(['result' => 'success', 'fileName' => $f, 'content' => $read($f), 'revision' => 'r']);
  case 'saveYml': case 'saveEnv': case 'saveOverride':
    $f = $action === 'saveYml' ? cm_compose_path($script) : ($action === 'saveEnv' ? "$dir/.env" : cm_override_path($script));
    file_put_contents($f, (string)($_POST['scriptContents'] ?? ''));
    echo "$f saved"; exit;
  case 'changeName':
    $name = preg_replace('/[^a-zA-Z0-9 _.\-()\[\]]/', '', (string)($_POST['newName'] ?? ''));
    file_put_contents("$dir/name", $name); $out(['result' => 'success']);
  case 'changeDesc':
    file_put_contents("$dir/description", (string)($_POST['newDesc'] ?? '')); $out(['result' => 'success']);
  case 'getStackSettings':
    $out(['result' => 'success', 'iconUrl' => trim($read("$dir/icon_url")), 'webuiUrl' => trim($read("$dir/webui_url")),
          'defaultProfile' => trim($read("$dir/default_profile")), 'waitForHealthy' => trim($read("$dir/wait_for_healthy")) === 'true',
          'waitTimeout' => trim($read("$dir/wait_timeout")), 'buildOnUpdate' => trim($read("$dir/build_on_update")) === 'true']);
  case 'setStackSettings':
    /* As Plus: whatever is not sent, or empty, is removed. */
    $files = ['iconUrl' => 'icon_url', 'webuiUrl' => 'webui_url', 'defaultProfile' => 'default_profile',
              'waitForHealthy' => 'wait_for_healthy', 'waitTimeout' => 'wait_timeout', 'buildOnUpdate' => 'build_on_update'];
    foreach ($files as $key => $file) {
      $v = trim((string)($_POST[$key] ?? ''));
      if (in_array($key, ['waitForHealthy', 'buildOnUpdate'], true) && $v !== 'true') $v = '';
      if ($v === '') @unlink("$dir/$file"); else file_put_contents("$dir/$file", $v);
    }
    $out(['result' => 'success']);
  case 'updateAutostart':
    file_put_contents("$dir/autostart", ($_POST['autostart'] ?? '') === 'true' ? 'true' : 'false'); $out(['result' => 'success']);
  case 'saveStackOrder':
    $order = array_values(array_filter((array)($_POST['projects'] ?? []), fn($p) => is_dir(cm_root().'/'.basename($p))));
    file_put_contents(cm_dir().'/stack-order.json', json_encode([realpath(cm_root()) => $order], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
    $out(['result' => 'success']);
  case 'checkStackUpdates': case 'checkAllStacksUpdates':
    usleep((int)(harness_latency() * 1e6));
    $file = cm_dir().'/update-status.json';
    $raw = json_decode($read($file), true) ?: ['version' => 1, 'stacks' => []];
    foreach ($raw['stacks'] as $k => $s) if ($action === 'checkAllStacksUpdates' || $k === $script) $raw['stacks'][$k]['lastChecked'] = time();
    file_put_contents($file, json_encode($raw, JSON_PRETTY_PRINT));
    $out(['result' => 'success', 'updates' => []]);
  case 'deleteStack':
    $name = basename(trim((string)($_POST['stackName'] ?? '')));
    if ($name === '' || !is_dir(cm_root()."/$name")) $out(['result' => 'error', 'message' => 'Stack not specified.']);
    exec('rm -rf '.escapeshellarg(cm_root()."/$name"));
    $out(['result' => 'success', 'message' => '']);
  case 'addStack':
    $name = trim((string)($_POST['stackName'] ?? ''));
    $folder = trim(preg_replace('/[^a-z0-9_-]/', '_', strtolower($name)), '_-') ?: 'compose';
    if (is_dir(cm_root()."/$folder")) $folder .= '-001';
    mkdir(cm_root()."/$folder", 0755, true);
    file_put_contents(cm_root()."/$folder/name", $name);
    file_put_contents(cm_root()."/$folder/description", (string)($_POST['stackDesc'] ?? ''));
    file_put_contents(cm_root()."/$folder/compose.yaml", "services:\n");
    file_put_contents(cm_root()."/$folder/compose.override.yaml", "services: {}\n");
    $out(['result' => 'success', 'project' => $folder, 'projectName' => $folder]);
  case 'getUiOperation':
    $op = cm_op_find((string)($_POST['operationId'] ?? ''), 'id');
    if (!$op) $out(['result' => 'error', 'message' => 'Operation receipt is unavailable.']);
    $st = cm_op_state($op);
    $out(['result' => 'success', 'operation' => $st['done'] ? ['state' => 'completed', 'exitCode' => $st['exitCode']] : ['state' => 'running']]);
  case 'getTerminalOutput':
    $op = cm_op_find((string)($_POST['session'] ?? ''), 'session');
    if (!$op) $out(['result' => 'error', 'message' => 'Terminal session is unavailable.']);
    $st = cm_op_state($op);
    $offset = (int)($_POST['offset'] ?? 0);
    $chunk = substr($st['text'], $offset);
    $out(['result' => 'success',
          'session' => $st['done'] ? ['state' => 'completed', 'exitCode' => $st['exitCode']] : ['state' => 'running'],
          'output' => ['data' => base64_encode($chunk), 'offset' => strlen($st['text']), 'generation' => 0, 'reset' => false, 'remaining' => false]]);
}
$out(['result' => 'error', 'message' => 'Unknown action '.$action]);
