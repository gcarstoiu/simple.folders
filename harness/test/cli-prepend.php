<?PHP
/* simple.folders - runs scripts/schedule.php against the harness from the
 * command line, as cron runs it on a server:
 *
 *   php -d auto_prepend_file=harness/test/cli-prepend.php \
 *       src/usr/local/emhttp/plugins/simple.folders/scripts/schedule.php stop ollama
 *
 * The harness paths and fixture containers come from prepend.php. Unraid's
 * DockerClient is replaced by one that changes the harness' containers the
 * way its Events.php mock does. No update check: the mock's adds updates at
 * random, and the tests need to know which containers have one.
 * Notifications land in state/notifications.log (prepend.php).
 *
 * NOT part of the plugin package. Never shipped.
 */
$_SERVER['DOCUMENT_ROOT'] = dirname(__DIR__).'/mock';
require_once dirname(__DIR__).'/prepend.php';
require_once dirname(__DIR__).'/mock/state.php';

define('SF_PHP', '/bin/true');

class DockerClient {
  public function flushCaches() {}
  public function restartContainer($id) { return $this->move($id, 'restart', ['running' => 'running']); }
  public function stopContainer($id)    { return $this->move($id, 'stop', ['running' => 'stopped', 'paused' => 'stopped']); }
  public function startContainer($id)   { return $this->move($id, 'start', ['stopped' => 'running']); }

  /* HARNESS_FAIL ("ollama:start") makes a call fail as Docker would: no
   * change, and an error text back. */
  private function move($id, string $action, array $to) {
    $ct = harness_find($id);
    if ($ct && harness_should_fail($ct['name'], $action)) return "Error: simulated failure on $action of {$ct['name']}";
    harness_mutate($id, function ($ct) use ($to) {
      if (!isset($to[$ct['state']])) return null;
      $ct['state'] = $to[$ct['state']];
      return $ct;
    });
    return true;
  }
}
