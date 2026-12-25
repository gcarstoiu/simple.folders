<?PHP
/* simple.folders harness - Compose Manager Plus's include/AutoUpdate.php.
 * As Plus: saveConfig keeps only the stacks it is sent, merged over what
 * was stored for each. NOT part of the plugin package. */
require_once dirname(__DIR__, 3).'/cm.php';
header('Content-Type: application/json');
$file = cm_dir().'/autoupdate.json';
$action = $_POST['action'] ?? '';
if ($action === 'getConfig') { echo is_file($file) ? file_get_contents($file) : '{}'; exit; }
if ($action === 'saveConfig') {
  $arr = json_decode((string)($_POST['data'] ?? '{}'), true);
  if (!is_array($arr)) { http_response_code(400); echo json_encode(['error' => 'Invalid JSON']); exit; }
  $old = json_decode((string)@file_get_contents($file), true) ?: [];
  foreach ($arr as $k => $v) if (is_array($v) && is_array($old[$k] ?? null)) $arr[$k] = array_merge($old[$k], $v);
  file_put_contents($file, json_encode($arr, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
  echo json_encode(['ok' => true]);
  exit;
}
echo json_encode(['error' => 'Unknown action']);
