<?PHP
/* simple.folders - which table columns show, and in what order.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Shape on disk:
 *
 *   { "order": ["status", "version", ...], "hidden": ["cport"],
 *     "compose": { "order": [...], "hidden": [...] } }
 *
 * The top level is the Docker tab's table; "compose" is the Compose tab's,
 * which has its own columns. Container or Stack (always first) and the row
 * menu (always last) are not listed: they can neither move nor hide. The
 * keys match COLUMNS in render.js and compose-render.js.
 */

require_once __DIR__.'/Paths.php';
require_once __DIR__.'/Guard.php';

/* Today's order. A key missing from a saved layout - a column added by a
 * later release - is shown, placed after the column it follows here. */
const SF_COLUMN_KEYS = ['status', 'version', 'schedule', 'network', 'cport', 'lan', 'cpu', 'memory', 'autostart'];

/* The Compose tab's: a stack has no ports of its own, and its containers'
 * are on the Docker tab. */
const SF_COMPOSE_COLUMN_KEYS = ['status', 'version', 'schedule', 'network', 'cpu', 'memory', 'autostart'];

function sf_column_keys(string $tab): array {
  return $tab === 'compose' ? SF_COMPOSE_COLUMN_KEYS : SF_COLUMN_KEYS;
}

function sf_columns_default(string $tab = 'docker'): array {
  return ['order' => sf_column_keys($tab), 'hidden' => []];
}

function sf_columns_raw(): array {
  $raw = is_file(SF_COLUMNS) ? json_decode((string)@file_get_contents(SF_COLUMNS), true) : null;
  return is_array($raw) ? $raw : [];
}

function sf_columns_load(string $tab = 'docker'): array {
  $raw = sf_columns_raw();
  if ($tab === 'compose') $raw = is_array($raw['compose'] ?? null) ? $raw['compose'] : [];
  if (!$raw) return sf_columns_default($tab);
  return sf_columns_clean((array)($raw['order'] ?? []), (array)($raw['hidden'] ?? []), $tab);
}

/* Known keys only, each once; anything missing goes in after the column it
 * follows in SF_COLUMN_KEYS (first, when that is missing too). The same rule
 * as cleanColumns() in store.js. */
function sf_columns_clean(array $order, array $hidden, string $tab = 'docker'): array {
  $keys = sf_column_keys($tab);
  $clean = [];
  foreach ($order as $key) {
    if (in_array($key, $keys, true) && !in_array($key, $clean, true)) $clean[] = $key;
  }
  foreach ($keys as $i => $key) {
    if (in_array($key, $clean, true)) continue;
    $at = $i === 0 ? false : array_search($keys[$i - 1], $clean, true);
    array_splice($clean, $at === false ? 0 : $at + 1, 0, [$key]);
  }

  $off = [];
  foreach ($hidden as $key) {
    if (in_array($key, $keys, true) && !in_array($key, $off, true)) $off[] = $key;
  }
  return ['order' => $clean, 'hidden' => $off];
}

function sf_columns_save(array $columns, string $tab = 'docker'): bool {
  sf_ensure_dirs();
  /* One tab's layout; the other's is kept as it is. */
  $raw = sf_columns_raw();
  $all = ['order' => $raw['order'] ?? SF_COLUMN_KEYS, 'hidden' => $raw['hidden'] ?? []];
  if (is_array($raw['compose'] ?? null)) $all['compose'] = $raw['compose'];
  if ($tab === 'compose') $all['compose'] = $columns;
  else $all = $columns + $all;
  $payload = json_encode($all, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
  return sf_write_atomic(SF_COLUMNS, $payload."\n");
}
