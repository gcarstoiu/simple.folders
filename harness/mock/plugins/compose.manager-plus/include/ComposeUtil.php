<?PHP
/* simple.folders harness - Compose Manager Plus's include/ComposeUtil.php:
 * commands, run as its page runs them with "background" off and receipts
 * on. NOT part of the plugin package. */
require_once dirname(__DIR__, 3).'/cm.php';
header('Content-Type: text/html');

$action = $_POST['action'] ?? '';
$folder = cm_folder((string)($_POST['path'] ?? ''));
$map = ['composeUp' => 'up', 'composeStop' => 'stop', 'composeDown' => 'down', 'composeUpPullBuild' => 'update'];

if ($action === 'composeLogs') { echo '/plugins/compose.manager/include/ShowTtyd.php?socket=compose_logs_'.$folder; exit; }
if (!isset($map[$action]) || !is_dir(cm_root()."/$folder")) { echo json_encode(['error' => 'configuration', 'message' => 'Stack not found.']); exit; }

$op = cm_op_start($folder, $map[$action]);
echo json_encode([
  'url' => '/plugins/compose.manager/include/ShowTtyd.php?done=1&socket=compose_action_'.$op['session'].'&session='.$op['session'].'&command='.$map[$action].'&bulk=0',
  'operations' => [$folder => $op['id']],
], JSON_UNESCAPED_SLASHES);
