<?PHP
/* simple.folders harness - the original Compose Manager's php/exec.php.
 * Like it, most fields go through urldecode() once more after PHP's own
 * decoding; scriptContents does not. NOT part of the plugin package. */
require_once dirname(__DIR__, 3).'/cm.php';
$action = $_POST['action'] ?? '';
$script = urldecode((string)($_POST['script'] ?? ''));
$dir = cm_root()."/$script";
$read = fn($f) => is_file($f) ? (string)file_get_contents($f) : '';
switch ($action) {
  case 'getYml':      echo json_encode(['result' => 'success', 'fileName' => 'docker-compose.yml', 'content' => $read("$dir/docker-compose.yml")]); exit;
  case 'getEnv':      echo json_encode(['result' => 'success', 'fileName' => '.env', 'content' => $read("$dir/.env")]); exit;
  case 'getOverride': echo json_encode(['result' => 'success', 'fileName' => 'docker-compose.override.yml', 'content' => $read("$dir/docker-compose.override.yml")]); exit;
  case 'saveYml': case 'saveEnv': case 'saveOverride':
    $f = $dir.'/'.['saveYml' => 'docker-compose.yml', 'saveEnv' => '.env', 'saveOverride' => 'docker-compose.override.yml'][$action];
    file_put_contents($f, (string)($_POST['scriptContents'] ?? ''));
    echo "$f saved"; exit;
  case 'changeName': file_put_contents("$dir/name", urldecode((string)($_POST['newName'] ?? ''))); echo json_encode(['result' => 'success']); exit;
  case 'changeDesc': file_put_contents("$dir/description", urldecode((string)($_POST['newDesc'] ?? ''))); echo json_encode(['result' => 'success']); exit;
  case 'updateAutostart': file_put_contents("$dir/autostart", urldecode((string)($_POST['autostart'] ?? ''))); echo json_encode(['result' => 'success']); exit;
  case 'deleteStack':
    $name = urldecode((string)($_POST['stackName'] ?? ''));
    exec('rm -rf '.escapeshellarg(cm_root()."/$name"));
    echo json_encode(['result' => 'success']); exit;
  case 'addStack':
    $name = urldecode((string)($_POST['stackName'] ?? ''));
    $folder = preg_replace('/\s+/', '_', trim(preg_replace('/ +/', ' ', str_replace(['"', "'", '&', '(', ')'], '', $name))));
    if (is_dir(cm_root()."/$folder")) $folder .= mt_rand();
    mkdir(cm_root()."/$folder", 0755, true);
    file_put_contents(cm_root()."/$folder/docker-compose.yml", "services:\n");
    file_put_contents(cm_root()."/$folder/name", $name);
    echo json_encode(['result' => 'success', 'message' => '']); exit;
}
echo json_encode(['result' => 'error', 'message' => 'Unknown action']);
