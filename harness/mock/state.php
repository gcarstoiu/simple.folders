<?PHP
/* simple.folders - local development harness.
 *
 * Mutable container state shared by every mock endpoint. Seeded from
 * harness/fixtures/containers.json on first use, then persisted to
 * harness/state/containers.json so actions survive across requests the way
 * real containers do.
 *
 * NOT part of the plugin package. Never shipped.
 */

define('HARNESS_ROOT', dirname(__DIR__));

/* With a stand-in Compose Manager (?cm=plus or ?cm=orig, see prepend.php;
 * HARNESS_CM on the command line), its stacks' containers join the
 * fixture's, in a state file of their own so the plain harness and its
 * tests never see them. */
if (!defined('HARNESS_CM')) define('HARNESS_CM', in_array(getenv('HARNESS_CM'), ['plus', 'orig'], true) ? getenv('HARNESS_CM') : '');
define('HARNESS_STATE', HARNESS_ROOT.'/state/'.(HARNESS_CM !== '' ? 'containers-cm.json' : 'containers.json'));
define('HARNESS_FIXTURES', HARNESS_ROOT.'/fixtures/containers.json');
define('HARNESS_CM_FIXTURES', HARNESS_ROOT.'/fixtures/compose/containers.json');

/* The fixture as read by the container source: with Compose Manager, its
 * containers and their Docker details added. */
function harness_fixture(): array {
  $f = (array)json_decode((string)file_get_contents(HARNESS_FIXTURES), true);
  if (HARNESS_CM === '') return $f;
  $c = (array)json_decode((string)file_get_contents(HARNESS_CM_FIXTURES), true);
  $f['containers'] = array_merge($f['containers'] ?? [], $c['containers'] ?? []);
  $f['docker'] = array_merge((array)($f['docker'] ?? []), (array)($c['docker'] ?? []));
  return $f;
}

/* Artificial latency (seconds) per simulated docker action, so the sequential
 * job engine in the UI is exercised against something that actually takes
 * time. Override with HARNESS_LATENCY=0 for fast test runs. Empty counts as
 * unset: serve.sh passes it to Docker even when it is not set. */
function harness_latency(): float {
  $env = getenv('HARNESS_LATENCY');
  return $env === false || $env === '' ? 0.6 : (float)$env;
}

/* Containers whose next action must fail, as "name:action" or "name:*".
 * Set HARNESS_FAIL="sonarr:stop,radarr:*" to exercise the error paths. */
function harness_should_fail(string $name, string $action): bool {
  $spec = getenv('HARNESS_FAIL');
  if (!$spec) return false;
  foreach (explode(',', $spec) as $rule) {
    [$n, $a] = array_pad(explode(':', trim($rule), 2), 2, '*');
    if ($n === $name && ($a === '*' || $a === $action)) return true;
  }
  return false;
}

function harness_load(): array {
  if (!file_exists(HARNESS_STATE)) {
    @mkdir(dirname(HARNESS_STATE), 0755, true);
    $seed = harness_fixture();
    harness_save($seed['containers']);
    return $seed['containers'];
  }
  $raw = json_decode(file_get_contents(HARNESS_STATE), true);
  return is_array($raw) ? $raw : [];
}

function harness_save(array $containers): void {
  @mkdir(dirname(HARNESS_STATE), 0755, true);
  /* Write-replace so a concurrent read never sees a half-written file. */
  $tmp = HARNESS_STATE.'.tmp';
  file_put_contents($tmp, json_encode($containers, JSON_PRETTY_PRINT|JSON_UNESCAPED_SLASHES));
  rename($tmp, HARNESS_STATE);
}

/* Mutate one container under an exclusive lock and return the new state. */
function harness_mutate(string $key, callable $fn) {
  $lock = fopen(HARNESS_STATE.'.lock', 'c');
  flock($lock, LOCK_EX);
  try {
    $containers = harness_load();
    $found = null;
    foreach ($containers as $i => $ct) {
      if ($ct['id'] === $key || $ct['name'] === $key) { $found = $i; break; }
    }
    if ($found === null) return null;
    $result = $fn($containers[$found]);
    if (is_array($result)) {
      $containers[$found] = $result;
      harness_save($containers);
    }
    return $containers[$found];
  } finally {
    flock($lock, LOCK_UN);
    fclose($lock);
  }
}

function harness_find(string $key): ?array {
  foreach (harness_load() as $ct) {
    if ($ct['id'] === $key || $ct['name'] === $key) return $ct;
  }
  return null;
}

/* Jitter the live CPU/memory figures so the dockerload stream looks alive. */
function harness_jitter(array $ct): array {
  if ($ct['state'] !== 'running') { $ct['cpu'] = 0; $ct['mem'] = 0; return $ct; }
  $ct['cpu'] = round(max(0.1, $ct['cpu'] * (0.85 + mt_rand(0, 300) / 1000)), 1);
  $ct['mem'] = (int)($ct['mem'] * (0.97 + mt_rand(0, 60) / 1000));
  return $ct;
}
