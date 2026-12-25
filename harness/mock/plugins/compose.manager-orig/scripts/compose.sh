#!/bin/sh
# simple.folders harness - the original Compose Manager's compose.sh, faked:
# prints what docker compose would and changes the harness's containers
# (mock/cm.php). NOT part of the plugin package.
HARNESS_CM=orig exec php "$(dirname "$0")/../../../cm-run.php" "$@"
