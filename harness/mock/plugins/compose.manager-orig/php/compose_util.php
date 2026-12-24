<?PHP
/* simple.folders harness - the original Compose Manager's
 * php/compose_util.php: only Logs, which answers with its viewer's address.
 * Its other commands run through a terminal window, which the Compose tab
 * does not use. NOT part of the plugin package. */
require_once dirname(__DIR__, 3).'/cm.php';
if (($_POST['action'] ?? '') === 'composeLogs') { echo '/plugins/compose.manager/php/show_ttyd.php'; exit; }
echo '';
