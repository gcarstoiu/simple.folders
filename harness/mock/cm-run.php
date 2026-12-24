<?PHP
/* simple.folders harness - runs a faked compose.sh command (mock/cm.php).
 * NOT part of the plugin package. */
$_SERVER['DOCUMENT_ROOT'] = __DIR__;
require_once dirname(__DIR__).'/prepend.php';
exit(cm_run_cli(array_slice($argv, 1)));
