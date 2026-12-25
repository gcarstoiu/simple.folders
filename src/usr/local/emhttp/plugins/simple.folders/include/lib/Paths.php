<?PHP
/* simple.folders - filesystem locations.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Folder definitions and downloaded icons live on the flash drive so they
 * survive a reboot - /usr/local/emhttp is a RAM filesystem on Unraid and is
 * rebuilt from the plugin package on every boot.
 *
 * Every path is overridable by defining the constant beforehand, which is how
 * the development harness points them at a scratch directory. Production code
 * never defines them.
 */

defined('SF_PLUGIN')     || define('SF_PLUGIN', 'simple.folders');
defined('SF_CONFIG_DIR') || define('SF_CONFIG_DIR', '/boot/config/plugins/'.SF_PLUGIN);
defined('SF_ICON_DIR')   || define('SF_ICON_DIR', SF_CONFIG_DIR.'/icons');
defined('SF_FOLDERS')    || define('SF_FOLDERS', SF_CONFIG_DIR.'/folders.json');

/* Which table columns show, and in what order. Saved on the server so every
 * device shows the same table. */
defined('SF_COLUMNS')    || define('SF_COLUMNS', SF_CONFIG_DIR.'/columns.json');

/* Container schedules (restart, off hours, auto-update), and the cron lines
 * made from them. Unraid's own scheduled jobs work the same way:
 * parse_cron_cfg() in webGui/include/Wrappers.php writes
 * /boot/config/plugins/<plugin>/<job>.cron and runs update_cron, which loads
 * every plugin's .cron file into cron. */
defined('SF_SCHEDULES')       || define('SF_SCHEDULES', SF_CONFIG_DIR.'/schedules.json');
defined('SF_SCHEDULES_CRON')  || define('SF_SCHEDULES_CRON', SF_CONFIG_DIR.'/schedules.cron');
defined('SF_UPDATE_CRON')     || define('SF_UPDATE_CRON', '/usr/local/sbin/update_cron');
defined('SF_SCHEDULE_SCRIPT') || define('SF_SCHEDULE_SCRIPT', '/usr/local/emhttp/plugins/'.SF_PLUGIN.'/scripts/schedule.php');
defined('SF_PHP')             || define('SF_PHP', '/usr/bin/php');

/* Unraid's notifications: notify -e event -s subject -d description
 * -i normal|warning|alert -l link (webGui/scripts/notify). */
defined('SF_NOTIFY')          || define('SF_NOTIFY', '/usr/local/emhttp/webGui/scripts/notify');

/* Per-job scratch for update runs. Deliberately on tmpfs: a job that did not
 * finish before a reboot is meaningless. */
defined('SF_RUN_DIR')    || define('SF_RUN_DIR', '/var/tmp/'.SF_PLUGIN);

/* Unraid's own docker manager - the only core code this plugin calls into. */
defined('SF_DOCKER_MAN') || define('SF_DOCKER_MAN', '/usr/local/emhttp/plugins/dynamix.docker.manager');

/* Unraid's container start order and per-container start delay. One
 * "<name> <seconds>" line per autostarted container, in start order.
 * Folder start order is written straight into this file rather than kept
 * alongside it (DESIGN_SPEC.md 13.9). */
defined('SF_DOCKER_MAN_AUTOSTART') || define('SF_DOCKER_MAN_AUTOSTART', '/var/lib/docker/unraid-autostart');

/* Unraid's container DISPLAY order, as the lock-and-drag on the stock Docker
 * page writes it: one <index>="<name>" line per container.
 *
 * Separate from the start order above, and deliberately so. Unraid's own
 * UserPrefs.php rewrites BOTH - saving a display order there re-sorts the
 * autostart file to match - which would quietly undo the start order a
 * folder owns. This plugin writes this file alone and never touches
 * unraid-autostart from here. */
defined('SF_USER_PREFS') || define('SF_USER_PREFS', '/boot/config/plugins/dockerMan/userprefs.cfg');

/* Docker label that assigns a container to a folder: simple.folders=<slug>.
 * Containers created later carrying this label join automatically. */
defined('SF_LABEL')      || define('SF_LABEL', 'simple.folders');

/* The plugin was called docker.folders before it was renamed to Simple
 * Folders. Container templates carrying the old label keep working: it is
 * read everywhere the current one is, just never written. */
defined('SF_LABEL_LEGACY') || define('SF_LABEL_LEGACY', 'docker.folders');
defined('SF_CONFIG_DIR_LEGACY') || define('SF_CONFIG_DIR_LEGACY', '/boot/config/plugins/docker.folders');

/* Compose Manager, the original (dcflachs) or Compose Manager Plus
 * (mstrhakr): both install under the same name. The Compose tab reads its
 * stacks from disk and runs its commands (lib/Compose.php). */
defined('SF_CM_DIR')       || define('SF_CM_DIR', '/usr/local/emhttp/plugins/compose.manager');
defined('SF_CM_CFG_DIR')   || define('SF_CM_CFG_DIR', '/boot/config/plugins/compose.manager');
defined('SF_CM_PLG')       || define('SF_CM_PLG', '/boot/config/plugins/compose.manager.plg');
/* Plus's per-project lock, which its compose.sh takes for every command
 * that changes a stack; a scheduled job takes it too. */
defined('SF_CM_LOCK_DIR')  || define('SF_CM_LOCK_DIR', '/var/run/compose.manager');

/* What Simple Folders keeps about stacks that Compose Manager does not:
 * colour and icon, and with the original a WebUI and the list's order. */
defined('SF_STACKS')       || define('SF_STACKS', SF_CONFIG_DIR.'/stacks.json');

/* Unraid's array state; the original refuses to run with it stopped. */
defined('SF_EMHTTP_VAR')   || define('SF_EMHTTP_VAR', '/var/local/emhttp/var.ini');
defined('SF_DOCKER')       || define('SF_DOCKER', '/usr/bin/docker');

function sf_ensure_dirs(): void {
  foreach ([SF_CONFIG_DIR, SF_ICON_DIR, SF_RUN_DIR] as $dir) {
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
  }
}
