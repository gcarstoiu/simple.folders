/* simple.folders - the Compose tab, against the harness's stand-in Compose
 * Manager (mock/cm.php): Plus (?cm=plus) and the original (?cm=orig).
 *
 *   ./harness/test/run.sh            runs these after ui.mjs
 *   ./harness/test/run.sh compose    only tests whose name has "compose"
 *
 * Made-up stacks only. NOT part of the plugin package. Never shipped.
 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE  = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots');
const STATE = join(HERE, '../state');
const BASE  = process.env.HARNESS_URL || 'http://localhost:8089';
const CDP   = process.env.CDP_URL || 'http://localhost:9222';
const ONLY  = process.argv[2] || '';

mkdirSync(SHOTS, { recursive: true });

const results = [];
let browser, page;

const t = (name, fn) => ({ name, fn });
function ok(cond, detail) { if (!cond) throw new Error(detail || 'assertion failed'); }
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => pause(250);
const shot = (name) => page.screenshot({ path: join(SHOTS, `compose-${name}.png`) });
const count = (sel) => page.$$eval(sel, (n) => n.length);
const text = (sel) => page.$eval(sel, (n) => n.textContent.trim()).catch(() => null);
const file = (rel) => readFileSync(join(STATE, rel), 'utf8');
const json = (rel) => JSON.parse(file(rel));

/* Reset, then open the Docker page with the given Compose Manager. */
async function fresh(cm = 'plus', query = '', width = 1440) {
  await page.setViewport({ width, height: 1000 });
  await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });
  /* Per-viewer settings (fold state, Classic view) start clean; a reload
   * keeps them. */
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
  await page.goto(`${BASE}/?nostream=1&cm=${cm}${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#sfc-root .sf-card', { timeout: 10000 });
}

async function waitFor(fn, what, ms = 15000) {
  const until = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > until) throw new Error('timed out waiting for ' + what);
    await pause(150);
  }
}

const stackRow = (key) => `#sfc-root .sf-row-stack[data-stack="${key}"]`;
const order = () => page.$$eval('#sfc-root .sf-row-stack', (n) => n.map((r) => r.dataset.stack).join(','));

async function openMenu(key) {
  await page.click(`${stackRow(key)} .sf-folder-icon`);
  await page.waitForSelector('.sf-cm-pop');
  await settle();
}

/* Click a button by its text within a scope. */
async function press(scope, label) {
  const done = await page.evaluate((s, want) => {
    const b = [...document.querySelectorAll(`${s} button`)].find((x) => x.textContent.replace(/\s+/g, ' ').trim().startsWith(want));
    if (!b || b.disabled) return false;
    b.click();
    return true;
  }, scope, label);
  if (!done) throw new Error(`no "${label}" to press in ${scope}`);
  await settle();
}

const panelText = () => page.$eval('.sf-panel', (n) => n.innerText).catch(() => '');
const panelRows = () => page.$$eval('.sf-panel .sf-panel-row', (rows) =>
  Object.fromEntries(rows.map((r) => [r.querySelector('.sf-panel-name').textContent, r.querySelector('.sf-panel-note').textContent])));
async function jobDone() {
  await page.waitForSelector('.sf-panel .sf-panel-foot', { timeout: 30000 });
  await settle();
}
async function closePanel() {
  const b = await page.$('.sf-panel-close');
  if (b) await b.click();
  await settle();
}

async function dragStack(from, to) {
  /* Mouse positions are on the screen: bring the rows onto it. */
  await page.$eval('#sfc-root .sf-card', (n) => n.scrollIntoView({ block: 'center' }));
  await settle();
  const g = await (await page.$(`${stackRow(from)} .sf-grip`)).boundingBox();
  const target = await (await page.$(stackRow(to))).boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 10, { steps: 4 });
  await page.mouse.move(target.x + 200, target.y + 2, { steps: 12 });
  await page.mouse.up();
  await pause(500);
}

/* ------------------------------------------------------------------ */
const TESTS = [

  t('compose: Plus\'s stacks in its start order, then those outside Compose Manager', async () => {
    await fresh('plus');
    ok(await order() === 'immich,paperless,monitoring,wiki,outside:cloud,outside:edge', 'order was ' + await order());
    const summary = await text('#sfc-root .sf-summary');
    ok(summary === '6 stacks · 18 containers · 15 running · 1 exited with an error · 1 update ready', 'summary was: ' + summary);
    ok((await text('#sfc-root .sf-section')).startsWith('Outside Compose Manager'), 'the section label');
    ok(await count(`${stackRow('outside:edge')} .sf-grip`) === 0, 'no grip on a stack outside Compose Manager');
    ok(await text(`${stackRow('immich')} .sf-badge-warn`) === '1 update', 'the update badge');
    ok(await text(`${stackRow('monitoring')} .sf-folder-alert`) === '1 exited with an error', 'the error under the status');
    const hidden = await page.evaluate(() => getComputedStyle(document.getElementById('compose_stacks').closest('.TableContainer')).display === 'none'
      && getComputedStyle(document.getElementById('startAllBtn').closest('.tipsterallowed')).display === 'none');
    ok(hidden, 'Compose Manager\'s own list and buttons are hidden');
    await shot('01-plus');
  }),

  t('compose: a stack unfolds to its containers, which start with the stack', async () => {
    await fresh('plus');
    ok(await count('#sfc-root .sf-row-ct') === 0, 'folded at first');
    await page.click(`${stackRow('paperless')} .sf-chevron`);
    await settle();
    const rows = await page.$$eval('#sfc-root .sf-row-ct', (n) => n.map((r) => r.dataset.container));
    ok(rows.join(',') === 'paperless-broker-1,paperless-db-1,paperless-gotenberg-1,paperless-tika-1,paperless-webserver-1', 'rows: ' + rows);
    ok(await count('#sfc-root .sf-row-ct .sf-grip') === 0, 'no grip: Compose orders a stack\'s containers');
    ok(await text('#sfc-root .sf-row-ct .sf-cm-with') === 'With the stack', 'autostart cell');
    ok((await text(`${stackRow('paperless')} .sf-folder-sub`)).startsWith('Documents · 5 containers'), 'the line under an open stack');
  }),

  t('compose: the stack menu has its commands in fixed slots, its start place, WebUIs, Down and Delete', async () => {
    await fresh('plus');
    await openMenu('immich');
    const pop = await page.$eval('.sf-cm-pop', (p) => ({
      slots: [...p.querySelectorAll('.sf-ctm-strip button')].map((b) => b.getAttribute('aria-label') + (b.disabled ? ' [off]' : '')),
      list: [...p.querySelectorAll('.sf-ctm-list .sf-menu-label')].map((n) => n.textContent),
      pos: p.querySelector('.sf-fm-pos') ? p.querySelector('.sf-fm-pos').textContent : '',
      web: [...p.querySelectorAll('.sf-fm-web-chip .sf-ctm-chip-name')].map((c) => c.textContent),
      foot: [...p.querySelectorAll('.sf-ctm-foot button')].map((b) => b.textContent),
      banner: p.querySelector('.sf-ctm-update') ? p.querySelector('.sf-ctm-update').textContent : ''
    }));
    ok(pop.slots.join('|') === 'Up, all up [off]|Stop, 4 up|Restart, 4 up|Update, pull, then up', 'slots: ' + pop.slots.join('|'));
    ok(pop.list.join('|') === 'Check for updates|Edit stack…|Schedule…|Logs', 'list: ' + pop.list.join('|'));
    ok(pop.pos.includes('1st of 4'), 'start place: ' + pop.pos);
    ok(pop.web.join() === 'immich-server', 'WebUIs: ' + pop.web);
    ok(pop.foot.join('|') === 'Down…|Delete stack…', 'footer: ' + pop.foot.join('|'));
    ok(pop.banner.includes('1 update ready'), 'the update banner');
    await shot('02-menu');
  }),

  t('compose: a container\'s menu belongs to its stack', async () => {
    await fresh('plus');
    await page.click(`${stackRow('paperless')} .sf-chevron`);
    await settle();
    await page.click('#sfc-root .sf-row-ct[data-container="paperless-webserver-1"] .sf-kebab');
    await page.waitForSelector('.sf-cm-pop.sf-ctm');
    const pop = await page.$eval('.sf-cm-pop', (p) => ({
      list: [...p.querySelectorAll('.sf-ctm-list .sf-menu-label')].map((n) => n.textContent),
      stack: p.querySelector('.sf-cm-instack') ? p.querySelector('.sf-cm-instack').textContent : '',
      foot: p.querySelectorAll('.sf-ctm-foot').length,
      chips: p.querySelectorAll('.sf-ctm-chip').length
    }));
    ok(pop.list.includes('Edit stack…') && pop.list.includes('Schedule…'), 'list: ' + pop.list);
    ok(pop.stack === 'paperless · service webserver', 'its stack: ' + pop.stack);
    ok(pop.foot === 0 && pop.chips === 0, 'no folder chips, no Force update or Remove');
    await press('.sf-cm-pop .sf-ctm-list', 'Schedule…');
    await page.waitForSelector('.sf-sch');
    ok((await text('.sf-sch-note-title')) === 'Follows the paperless stack’s schedule', 'note: ' + await text('.sf-sch-note-title'));
    await page.keyboard.press('Escape');
    await settle();
    await page.click('#sfc-root .sf-row-ct[data-container="paperless-webserver-1"] .sf-kebab');
    await page.waitForSelector('.sf-cm-pop.sf-ctm');
    await press('.sf-cm-pop .sf-ctm-list', 'Edit stack…');
    await page.waitForSelector('.sf-cm-labels', { timeout: 10000 });
    ok(await page.evaluate(() => document.activeElement && document.activeElement.closest('tr[data-service="webserver"]') !== null),
       'the editor opens on the container\'s labels');
  }),

  t('compose: a stack outside Compose Manager offers start, stop and restart only', async () => {
    await fresh('plus');
    await openMenu('outside:edge');
    const slots = await page.$$eval('.sf-cm-pop .sf-ctm-strip button', (b) => b.map((x) => x.querySelector('.sf-fm-act-label').textContent));
    ok(slots.join() === 'Start,Stop,Restart', 'slots: ' + slots);
    ok((await text('.sf-cm-pop .sf-cm-ronote')).startsWith('Started outside Compose Manager'), 'the note');
    ok(await count('.sf-cm-pop .sf-ctm-foot') === 0, 'no Down or Delete');
    const list = await page.$$eval('.sf-cm-pop .sf-ctm-list .sf-menu-label', (n) => n.map((x) => x.textContent));
    ok(list.join() === 'Logs', 'list: ' + list);
  }),

  t('compose: Update pulls, recreates only what changed, and says so per container', async () => {
    await fresh('plus');
    await openMenu('immich');
    await press('.sf-cm-pop .sf-ctm-update', 'Update');
    await page.waitForSelector('.sf-panel');
    ok((await text('.sf-panel-title')) === 'Updating immich', 'title');
    await jobDone();
    const rows = await panelRows();
    ok(rows['Pull images'] === '1 new', 'pull row: ' + rows['Pull images']);
    ok(rows['immich-server'] === 'updated', 'immich-server: ' + rows['immich-server']);
    ok(rows['immich-redis'] === 'up to date', 'immich-redis: ' + rows['immich-redis']);
    ok((await text('.sf-panel-log')).includes('Container immich-server  Started'), 'the log, as a terminal would show it');
    ok(!(await text('.sf-panel-log')).includes('\u001b'), 'no terminal codes in the log');
    await shot('03-update');
    await closePanel();
    ok((await text(`${stackRow('immich')} .sf-cell:nth-child(4)`)) !== '1 update', 'the badge went');
  }),

  t('compose: Stop and Up go through Compose Manager Plus', async () => {
    await fresh('plus');
    await openMenu('paperless');
    await press('.sf-cm-pop .sf-ctm-strip', 'Stop');
    await jobDone();
    ok((await panelRows())['paperless-webserver-1'] === 'stopped', 'webserver stopped');
    await closePanel();
    ok((await text(`${stackRow('paperless')} .sf-folder-status`)) === 'Stopped', 'the stack reads Stopped');
    await openMenu('paperless');
    await press('.sf-cm-pop .sf-ctm-strip', 'Up');
    await jobDone();
    await closePanel();
    ok((await text(`${stackRow('paperless')} .sf-folder-status`)) === '5 of 5 running', 'all up again');
  }),

  t('compose: a container that exits after Up keeps the panel open, marked failed', async () => {
    await fresh('plus');
    await openMenu('monitoring');
    await press('.sf-cm-pop .sf-ctm-strip', 'Restart');
    await jobDone();
    const rows = await panelRows();
    ok(rows['monitoring-cadvisor-1'] === 'exited, code 1', 'cadvisor: ' + rows['monitoring-cadvisor-1']);
    ok(rows['monitoring-grafana-1'] === 'restarted', 'grafana: ' + rows['monitoring-grafana-1']);
    ok((await text('.sf-panel-foot')).includes('1 container not running'), 'summary: ' + await text('.sf-panel-foot'));
    await pause(7000);
    ok(await count('.sf-panel') === 1, 'still open to be read');
    await closePanel();
  }),

  t('compose: Down asks first, removes the containers, and Up makes them again', async () => {
    await fresh('plus');
    await openMenu('wiki');
    await press('.sf-cm-pop .sf-ctm-foot', 'Down…');
    ok((await text('.sf-dialog-title')) === 'Take “wiki” down?', 'asks first');
    await press('.sf-dialog-foot', 'Down');
    await jobDone();
    await closePanel();
    ok((await text(`${stackRow('wiki')} .sf-folder-status`)) === 'No containers', 'its containers are gone');
    await openMenu('wiki');
    await press('.sf-cm-pop .sf-ctm-strip', 'Up');
    await jobDone();
    await closePanel();
    ok((await text(`${stackRow('wiki')} .sf-folder-status`)) === '2 of 2 running', 'made and started again');
  }),

  t('compose: the start order moves with the menu\'s arrows and by dragging (Plus)', async () => {
    await fresh('plus');
    await openMenu('immich');
    await page.click('.sf-cm-pop .sf-fm-move[title="Start later"]');
    await waitFor(async () => (await order()).startsWith('paperless,immich'), 'the new order');
    const saved = json('cm/stack-order.json');
    ok(Object.values(saved)[0].join() === 'paperless,immich,monitoring,wiki', 'stack-order.json: ' + JSON.stringify(saved));
    await dragStack('wiki', 'paperless');
    await waitFor(async () => (await order()).startsWith('wiki,'), 'wiki first, was ' + await order());
    ok(Object.values(json('cm/stack-order.json'))[0].join() === 'wiki,paperless,immich,monitoring', 'saved after the drag');
  }),

  t('compose: autostart writes Compose Manager\'s own setting', async () => {
    await fresh('plus');
    await page.click(`${stackRow('wiki')} .sf-switch`);
    await waitFor(() => file('cm/projects/wiki/autostart') === 'true', 'the autostart file');
    await waitFor(async () => (await text(`${stackRow('wiki')} .sf-switch-label`)) === 'On', 'the switch');
  }),

  t('compose: a stack\'s schedule lists its containers, and offers Plus\'s own update off', async () => {
    await fresh('plus');
    await openMenu('paperless');
    await press('.sf-cm-pop .sf-ctm-list', 'Schedule…');
    await page.waitForSelector('.sf-sch');
    ok((await text('.sf-sch-mem-title')) === '5 of 5 containers follow the stack', 'members head: ' + await text('.sf-sch-mem-title'));
    const sections = await page.$$('.sf-sch-sec');
    await (await sections[2].$('.sf-switch')).click();
    await settle();
    const clash = await text('.sf-cm-clash p');
    ok(clash === 'Compose Manager Plus also updates this stack, every Sunday at 03:00. With both on, it may update twice.', 'clash: ' + clash);
    await press('.sf-cm-clash', 'Switch Plus’s update off');
    await waitFor(async () => (await text('.sf-cm-clash')) === 'Compose Manager Plus no longer updates this stack.', 'Plus switched off');
    const auto = json('cm/autoupdate.json');
    const entry = Object.entries(auto).find(([k]) => k.endsWith('/paperless'))[1];
    ok(entry.enabled === false && entry.schedule === 'weekly', 'its entry, kept and off: ' + JSON.stringify(entry));
    ok(auto.defaults && auto.defaults.parallel_limit === 4, 'the rest of Plus\'s settings kept');
    await page.click('.sf-sch-mem-row:last-child .sf-switch');
    await press('.sf-dialog-foot', 'Save');
    await waitFor(async () => (await count('.sf-sch')) === 0, 'the dialog to close');
    const saved = json('config/schedules.json').stacks.paperless;
    ok(saved.update && saved.restart && saved.skip.join() === 'paperless-webserver-1', 'saved: ' + JSON.stringify(saved));
    const cron = file('config/schedules.cron');
    ok(cron.includes("'stack-restart' 'paperless'"), 'its cron line');
    await shot('04-schedule');
  }),

  t('compose: the stack editor reads and writes Compose Manager\'s files', async () => {
    await fresh('plus');
    writeFileSync(join(STATE, 'cm/projects/paperless/wait_for_healthy'), 'true');
    await openMenu('paperless');
    await press('.sf-cm-pop .sf-ctm-list', 'Edit stack…');
    await page.waitForSelector('.sf-cm-code');
    await waitFor(async () => (await page.$eval('.sf-cm-code', (n) => n.value)).includes('services:'), 'the compose file');
    ok((await text('.sf-cm-check')) === 'Checked: 5 services, no problems found', 'check: ' + await text('.sf-cm-check'));
    await press('.sf-cm-filetabs', '.env');
    ok((await text('.sf-cm-check')) === '7 variables, passed to webserver by env_file', 'env: ' + await text('.sf-cm-check'));
    await press('.sf-cm-filetabs', 'Service labels');
    const web = await page.$eval('.sf-cm-labels tr[data-service="webserver"] input[aria-label^="WebUI"]', (n) => n.value);
    ok(web === 'http://[IP]:[PORT:8000]/', 'webserver WebUI read from the override: ' + web);
    await page.type('.sf-cm-labels tr[data-service="broker"] input[aria-label^="Icon"]', 'https://example.org/redis.png');
    await page.$eval('#sf-cm-desc', (n) => { n.value = ''; });
    await page.type('#sf-cm-desc', 'Paper archive');
    await page.$eval('#sf-cm-webui', (n) => { n.value = ''; });
    await page.type('#sf-cm-webui', 'http://[IP]:[PORT:8010]/');
    await shot('05-editor');
    await press('.sf-dialog-foot', 'Save');
    await waitFor(async () => (await count('.sf-cm-code')) === 0, 'the editor to close');
    const over = file('cm/projects/paperless/compose.override.yaml');
    /* js-yaml quotes as it likes; the YAML means the same either way. */
    ok(/broker:\s*\n\s*labels:\s*\n(?:\s+.*\n)*?\s+["']?net\.unraid\.docker\.icon["']?: ["']https:\/\/example\.org\/redis\.png["']/.test(over), 'the broker\'s icon label:\n' + over);
    ok(/["']?net\.unraid\.docker\.webui["']?: ["']http:\/\/\[IP\]:\[PORT:8000\]\/["']/.test(over), 'the webserver\'s label kept');
    ok(file('cm/projects/paperless/description') === 'Paper archive', 'the description');
    ok(file('cm/projects/paperless/webui_url') === 'http://[IP]:[PORT:8010]/', 'the WebUI');
    ok(existsSync(join(STATE, 'cm/projects/paperless/wait_for_healthy')), 'Plus\'s other settings kept');
  }),

  t('compose: saving a stack after a refresh keeps its name and Plus\'s own icon', async () => {
    await fresh('plus');
    /* An icon set in Plus, and none chosen here. */
    writeFileSync(join(STATE, 'cm/projects/wiki/icon_url'), 'https://example.org/wiki.png');
    const looks = json('config/stacks.json');
    delete looks.stacks.wiki;
    writeFileSync(join(STATE, 'config/stacks.json'), JSON.stringify(looks));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#sfc-root .sf-card');
    ok((await page.$eval(`${stackRow('wiki')} .sf-folder-icon img`, (n) => n.getAttribute('src'))).includes('IconCache.php?src='), 'Plus\'s picture shows');
    await openMenu('wiki');
    await press('.sf-cm-pop .sf-ctm-list', 'Edit stack…');
    await waitFor(async () => (await page.$eval('.sf-cm-code', (n) => n.value)).includes('services:'), 'the compose file');
    await pause(6000);
    await page.$eval('#sf-cm-desc', (n) => { n.value = ''; });
    await page.type('#sf-cm-desc', 'Team notes');
    await press('.sf-dialog-foot', 'Save');
    await waitFor(async () => (await count('.sf-cm-code')) === 0, 'the editor to close: ' + await text('.sf-cm-save-error') + ' ' + await text('#sf-cm-name-error'));
    ok(json('config/stacks.json').stacks.wiki.icon === null, 'no icon of its own written');
    ok(file('cm/projects/wiki/icon_url') === 'https://example.org/wiki.png', 'Plus\'s icon left as it was');
  }),

  t('compose: a new stack is made by Compose Manager, with its files', async () => {
    await fresh('plus');
    await page.click('#sfc-root .sf-btn-primary');
    await page.waitForSelector('#sf-cm-name');
    await page.type('#sf-cm-name', 'Notes app');
    await page.$eval('.sf-cm-code', (n) => { n.value = 'services:\n  notes:\n    image: docker.io/library/nginx:1\n'; n.dispatchEvent(new Event('input')); });
    await press('.sf-dialog-foot', 'Create');
    await waitFor(async () => (await count(stackRow('notes_app'))) === 1, 'the new stack');
    ok(file('cm/projects/notes_app/compose.yaml').includes('image: docker.io/library/nginx:1'), 'its compose file');
    ok(file('cm/projects/notes_app/name') === 'Notes app', 'its name');
  }),

  t('compose: Delete stack takes it down first, then deletes its folder', async () => {
    await fresh('plus');
    await openMenu('monitoring');
    await press('.sf-cm-pop .sf-ctm-foot', 'Delete stack…');
    ok((await text('.sf-dialog-title')) === 'Delete stack “monitoring”?', 'title');
    const files = await page.$$eval('.sf-cm-files-list span', (n) => n.map((x) => x.textContent));
    ok(files.includes('compose.yaml') && files.includes('Its name, description, icon and schedule'), 'what goes: ' + files);
    ok((await text('.sf-dialog-foot .sf-btn-danger')) === 'Take down and delete', 'the button says it');
    await press('.sf-dialog-foot', 'Take down and delete');
    await waitFor(async () => (await count(stackRow('monitoring'))) === 0, 'the stack to go', 30000);
    await closePanel();
    ok(!existsSync(join(STATE, 'cm/projects/monitoring')), 'its folder is gone');
    ok(await count('#sfc-root .sf-row-stack[data-stack="outside:monitoring"]') === 0, 'its containers went with it');
  }),

  t('compose: the original starts every stack at once, has no update checks, and runs through Simple Folders', async () => {
    await fresh('orig');
    ok((await text('#sfc-root .sf-cm-note')).startsWith('Compose Manager starts every stack set to autostart at the same time'), 'the note');
    ok(await order() === 'immich,monitoring,paperless,wiki,outside:cloud,outside:edge', 'by name: ' + await order());
    const foot = await page.$$eval('#sfc-root .sf-cm-foot button', (b) => b.map((x) => x.textContent.trim()));
    ok(foot.join('|') === 'Start all|Stop all|Update all', 'foot: ' + foot.join('|'));
    await openMenu('wiki');
    ok(await count('.sf-cm-pop .sf-fm-pos') === 0, 'no start place');
    const list = await page.$$eval('.sf-cm-pop .sf-ctm-list .sf-menu-label', (n) => n.map((x) => x.textContent));
    ok(list.join('|') === 'Edit stack…|Schedule…|Logs', 'list: ' + list.join('|'));
    await press('.sf-cm-pop .sf-ctm-strip', 'Up');
    await jobDone();
    ok((await text('.sf-panel-log')).includes('Container wiki-db-1  Started'), 'compose.sh\'s output');
    await closePanel();
    ok((await text(`${stackRow('wiki')} .sf-folder-status`)) === '2 of 2 running', 'running');
    await shot('06-original');
  }),

  t('compose: the original\'s second decoding leaves names and descriptions as typed', async () => {
    await fresh('orig');
    await openMenu('wiki');
    await press('.sf-cm-pop .sf-ctm-list', 'Edit stack…');
    await waitFor(async () => (await page.$eval('.sf-cm-code', (n) => n.value)).includes('services:'), 'the compose file');
    await page.$eval('#sf-cm-desc', (n) => { n.value = ''; });
    await page.type('#sf-cm-desc', 'Wiki + notes, 100% ours');
    await press('.sf-dialog-foot', 'Save');
    await waitFor(async () => (await count('.sf-cm-code')) === 0, 'the editor to close');
    ok(file('cm/projects/wiki/description') === 'Wiki + notes, 100% ours', 'description: ' + file('cm/projects/wiki/description'));
  }),

  t('compose: with the original, dragging orders the list only', async () => {
    await fresh('orig');
    await dragStack('wiki', 'immich');
    await waitFor(async () => (await order()).startsWith('wiki,immich'), 'the new order, was ' + await order());
    ok(json('config/stacks.json').order.join() === 'wiki,immich,monitoring,paperless', 'kept by Simple Folders');
  }),

  t('compose: Classic view on the Compose tab is its own', async () => {
    await fresh('plus');
    await page.click('#sfc-root .sf-classic input');
    await settle();
    const shown = await page.evaluate(() => getComputedStyle(document.getElementById('compose_stacks').closest('.TableContainer')).display !== 'none');
    ok(shown, 'Compose Manager\'s list is back');
    ok((await text('#sfc-root .sf-notice')).startsWith('Classic view is on'), 'the notice');
    ok(await count('#sf-root .sf-card') === 1, 'the Docker tab is still drawn');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#sfc-root .sf-notice');
    ok(await page.evaluate(() => !document.documentElement.classList.contains('sfc-takeover')), 'remembered on reload');
  }),

  t('compose: in tabbed view the stacks show under the Compose tab only', async () => {
    await fresh('plus', '&tabbed=1');
    const where = await page.evaluate(() => {
      const panel = document.getElementById('sfc-root').closest('[role="tabpanel"]');
      return panel && panel.contains(document.getElementById('compose_stacks'));
    });
    ok(where, 'inside the panel that holds Compose Manager\'s list');
  }),

  t('compose: on a phone the stack and container menus open as on the Docker tab', async () => {
    await fresh('plus', '', 390);
    const tap = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel);
    const card = (sel) => page.$eval(sel, (n) => {
      const r = n.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), top: Math.round(r.top), screen: innerWidth };
    });
    const close = async (sel) => {
      await page.keyboard.press('Escape');
      await page.waitForFunction((s) => !document.querySelector(s), { timeout: 3000 }, sel);
    };

    await tap('#sf-root .sf-row-ct .sf-kebab');
    await page.waitForSelector('.sf-ctm');
    const docker = await card('.sf-ctm');
    await close('.sf-ctm');

    await page.click(`${stackRow('paperless')} .sf-chevron`);
    await settle();
    for (const sel of [`${stackRow('immich')} .sf-strip-btn`, '#sfc-root .sf-row-ct[data-container="paperless-webserver-1"] .sf-kebab']) {
      await tap(sel);
      await page.waitForSelector('.sf-cm-pop.sf-ctm');
      const box = await card('.sf-cm-pop');
      ok(box.width === docker.width, `${sel}: the Docker tab's card, ${box.width} wide against ${docker.width}`);
      ok(box.left >= 8 && box.right <= box.screen - 8, `${sel}: on the screen, ${box.left}-${box.right} of ${box.screen}`);
      if (sel.includes('kebab')) { await settle(); await shot('07-phone'); }
      await close('.sf-cm-pop');
    }

    await tap(`${stackRow('immich')} .sf-folder-icon`);
    await page.waitForSelector('.sf-cm-pop.sf-fm');
    const stack = await card('.sf-cm-pop');
    ok(stack.left >= 8 && stack.right <= stack.screen - 8, `the stack menu on the screen, ${stack.left}-${stack.right} of ${stack.screen}`);
    ok(await count('.sf-cm-scrim, .sf-cm-sheet, .sf-sheet-grab') === 0, 'no sheet and no scrim');
    await close('.sf-cm-pop');
  }),

  t('compose: Compose Manager\'s own page draws the tab with what it needs', async () => {
    await fresh('plus', '&header=1');
    ok(await count('#sf-root') === 0, 'no Docker tab there');
    await openMenu('paperless');
    ok(await count('.sf-cm-pop .sf-ctm-strip button') === 4, 'the menu works');
  }),

  t('compose: with Plus hiding them, the Docker tab leaves its stacks\' containers out', async () => {
    await fresh('plus');
    ok(await count('#sf-root .sf-row-ct[data-container="immich-server"]') === 1, 'shown by default');
    const cfg = join(STATE, 'cm/compose.manager.cfg');
    writeFileSync(cfg, file('cm/compose.manager.cfg').replace('HIDE_COMPOSE_FROM_DOCKER="false"', 'HIDE_COMPOSE_FROM_DOCKER="true"'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#sf-root .sf-card');
    ok(await count('#sf-root .sf-row-ct[data-container="immich-server"]') === 0, 'hidden as Plus says');
    ok(await count('#sf-root .sf-row-ct[data-container="edge-proxy-1"]') === 1, 'one Plus does not hold stays');
    ok(await count(`${stackRow('immich')}`) === 1, 'still on the Compose tab');
  }),

  t('compose: the Compose tab\'s columns are its own', async () => {
    await fresh('plus');
    await page.click('#sfc-root .sf-btn-cols');
    await page.waitForSelector('.sf-cols');
    await page.click('.sf-cols input[data-col="network"]');
    await pause(700);
    ok(!(await page.$$eval('#sfc-root .sf-row-head .sf-cell', (n) => n.map((x) => x.textContent))).includes('Network'), 'gone here');
    ok((await page.$$eval('#sf-root .sf-row-head .sf-cell', (n) => n.map((x) => x.textContent))).includes('Network'), 'still on the Docker tab');
    ok(json('config/columns.json').compose.hidden.join() === 'network', 'saved apart');
  }),
];

/* ------------------------------------------------------------------ */
browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: { width: 1440, height: 1000 } });
page = await browser.newPage();
page.on('pageerror', (err) => results.push({ name: 'PAGE ERROR', error: err.message }));
page.on('console', (msg) => { if (msg.type() === 'error') results.push({ name: 'CONSOLE ERROR', error: msg.text() }); });
page.on('dialog', (d) => d.dismiss());

for (const test of TESTS) {
  if (ONLY && !test.name.includes(ONLY)) continue;
  try {
    await test.fn();
    results.push({ name: test.name, pass: true });
    console.log(`  ok   ${test.name}`);
  } catch (err) {
    results.push({ name: test.name, pass: false, error: err.message });
    console.log(`  FAIL ${test.name}\n       ${err.message}`);
    try { await shot(`fail-${test.name.slice(9, 49).replace(/\W+/g, '-')}`); } catch (e) {}
  }
}

/* Leave the harness as the Docker tab's tests expect it. */
await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });
await page.close();
await browser.disconnect();

const failed = results.filter((r) => r.pass === false || r.error);
console.log(`\n${results.filter((r) => r.pass).length} passed, ${failed.length} failed`);
if (failed.length) {
  for (const f of failed) console.log(`  - ${f.name}: ${f.error}`);
  process.exit(1);
}
