/* simple.folders - UI tests against the local harness.
 *
 * Walks DESIGN_SPEC.md 15's acceptance checklist with real clicks and real
 * keystrokes, and writes a screenshot per state into harness/test/shots.
 *
 *   ./harness/test/run.sh            everything
 *   ./harness/test/run.sh filter     only tests whose name contains "filter"
 *
 * Connects to a Chrome already listening on CDP (see run.sh), so no browser
 * is downloaded.
 *
 * NOT part of the plugin package. Never shipped.
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE  = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots');
const BASE  = process.env.HARNESS_URL || 'http://localhost:8089';
const CDP   = process.env.CDP_URL || 'http://localhost:9222';
const ONLY  = process.argv[2] || '';

mkdirSync(SHOTS, { recursive: true });

const results = [];
let browser, page;

/* ------------------------------------------------------------------ */
const t = (name, fn) => ({ name, fn });

function ok(cond, detail) {
  if (!cond) throw new Error(detail || 'assertion failed');
}

/* Popovers fade in over 140ms; a shot taken sooner catches them half drawn. */
const settle = () => new Promise((r) => setTimeout(r, 250));

async function shot(name) {
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

/* Reset server state and reload with a clean per-viewer preference set. */
async function fresh(query = '') {
  await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });
  await page.evaluateOnNewDocument(() => { try { localStorage.clear(); } catch (e) {} });
  await page.goto(`${BASE}/?nostream=1${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.sf-card', { timeout: 10000 });
}

const count = (sel) => page.$$eval(sel, (n) => n.length);

/* What the cron lines call. */
const SCRIPT = "/usr/bin/php -f '/usr/local/emhttp/plugins/simple.folders/scripts/schedule.php'";

/* A time in the schedule dialog, by its part's title and its label. */
const setTime = (part, label, value) => page.evaluate((p, l, v) => {
  const sec = [...document.querySelectorAll('.sf-sch-sec')].find((s) => s.querySelector('.sf-sch-title').textContent === p);
  const input = [...sec.querySelectorAll('.sf-sch-field')].find((f) => f.firstChild.textContent === l).querySelector('input');
  input.value = v;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}, part, label, value);
const text  = (sel) => page.$eval(sel, (n) => n.textContent.trim()).catch(() => null);

/* ------------------------------------------------------------------
 * Tests
 * ---------------------------------------------------------------- */
const TESTS = [

  t('renders the table with the expected totals', async () => {
    await fresh();
    ok(await count('.sf-row-folder') === 3, 'expected 3 folder rows');
    ok(await count('.sf-row-ct') === 16, 'expected 16 container rows');
    const summary = await text('.sf-summary');
    ok(summary === '16 containers · 13 running · 1 unhealthy · 1 restarting · 3 folders · 4 updates ready',
       `summary was: ${summary}`);
    await shot('01-overview');
  }),

  t('the icon sprite loads under its version, so a new glyph is never served from an old copy', async () => {
    await fresh();
    const urls = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('glyphs.svg')));
    ok(urls.length === 1 && /glyphs\.svg\?v=\d+$/.test(urls[0]), `sprite fetched as ${JSON.stringify(urls)}`);
    ok(await page.$eval('#sf-g-power', (s) => s.tagName) === 'symbol', 'the sprite is in the page');
  }),

  t('folded folders show every member icon, uncapped', async () => {
    await fresh('&folded=all');
    ok(await count('.sf-row-ct') === 6, 'only the loose containers should be listed');
    /* Media has 5 members: all five icons, no "+N" overflow. */
    const strips = await page.$$eval('.sf-row-folder .sf-strip',
      (nodes) => nodes.map((n) => n.children.length));
    /* Folder order is the fixture order: Media(5), Smart home(3), AI(2). */
    ok(JSON.stringify(strips) === '[5,3,2]', `strip sizes were ${JSON.stringify(strips)}`);
    const plus = await page.$$eval('.sf-strip', (n) => n.map((s) => s.textContent).join(''));
    ok(!/\+\d/.test(plus), 'found a "+N" overflow marker');
    await shot('02-folded');
  }),

  t('the icon strip wraps instead of overlapping at the narrowest width', async () => {
    await page.setViewport({ width: 1100, height: 900 });
    await fresh('&folded=all');

    const media = await page.$('.sf-row-folder[data-folder="f-media"]');
    const box = await media.boundingBox();
    const strip = await (await media.$('.sf-strip')).boundingBox();
    const status = await (await media.$('.sf-folder-status')).boundingBox();

    ok(strip.x + strip.width <= status.x + 1,
       `the strip (ends ${strip.x + strip.width}) overlaps the status column (starts ${status.x})`);
    ok(box.height >= 64, 'the folder row should grow to fit the strip');
    await shot('03-narrow-1100');
    await page.setViewport({ width: 1440, height: 1000 });
  }),

  t('clicking a folded icon opens that container\'s popover', async () => {
    await fresh('&folded=all');
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-strip-btn');
    await page.waitForSelector('.sf-ctm', { timeout: 3000 });
    const head = await text('.sf-ctm-name');
    ok(head === 'plex', `popover header was "${head}", expected the container name`);
    ok(await text('.sf-ctm-state') === 'Running', 'the header should show the state');
    await settle();
    await shot('04-container-menu-from-strip');
  }),

  t('the popover strip keeps its slots and greys what cannot run', async () => {
    await fresh('&folded=all');
    const cases = [
      ['plex',        [['Stop', true],  ['Restart', true],  ['Pause', true],   ['WebUI', true]]],
      ['zigbee2mqtt', [['Stop', true],  ['Restart', false], ['Resume', true],  ['WebUI', false]]],
      ['prowlarr',    [['Start', true], ['Restart', false], ['Pause', false],  ['WebUI', false]]]
    ];
    for (const [name, want] of cases) {
      await openContainer(name);
      const got = await page.$$eval('.sf-ctm-act', (n) => n.map((b) => [b.textContent.trim(), !b.disabled]));
      ok(JSON.stringify(got) === JSON.stringify(want), `${name}: strip was ${JSON.stringify(got)}`);
      ok(await count('.sf-ctm-update') === 0, `${name} has no update, so no banner`);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.sf-ctm'), { timeout: 3000 });
    }

    await openContainer('sonarr');
    ok(await text('.sf-ctm-update-text') === 'Update ready', 'sonarr should show the update banner');
    const risky = await page.$$eval('.sf-ctm-risk', (n) => n.map((b) => b.textContent.trim()));
    ok(JSON.stringify(risky) === '["Force update…","Remove…"]', `footer was ${JSON.stringify(risky)}`);

    /* The overlay layer is outside #sf-root: Unraid's button styling must
     * not reach the strip or the chips. */
    for (const sel of ['.sf-ctm-act', '.sf-ctm-chip']) {
      const s = await page.$eval(sel, (n) => {
        const c = getComputedStyle(n);
        return { transform: c.textTransform, minWidth: c.minWidth, border: c.borderTopWidth };
      });
      ok(s.transform === 'none', `${sel} got uppercased by Unraid`);
      ok(s.minWidth !== '86px', `${sel} picked up Unraid's min-width`);
      ok(s.border === '1px', `${sel} lost its own border (${s.border})`);
    }
    await settle();
    await shot('04b-container-popover-update');
  }),

  t('a paused container stops from its popover', async () => {
    await fresh('&folded=all');
    await openContainer('zigbee2mqtt');
    await page.evaluate(() => [...document.querySelectorAll('.sf-ctm-act')]
      .find((b) => b.textContent.trim() === 'Stop').click());
    await page.waitForFunction(() => {
      const ct = window.SimpleFolders.store.container('zigbee2mqtt');
      return ct && ct.state === 'stopped';
    }, { timeout: 10000 });
  }),

  t('a folder chip moves the container and None takes it out', async () => {
    await fresh();
    const folderOf = (name) => page.evaluate((n) => {
      const f = window.SimpleFolders.store.folderOf(n);
      return f ? f.id : null;
    }, name);

    await openContainer('immich');
    const chips = await page.$$eval('.sf-ctm-chip',
      (n) => n.map((b) => [b.textContent.trim(), b.getAttribute('aria-pressed')]));
    ok(chips.map((c) => c[0]).join('|') === 'None|Media|Smart home|AI|New folder',
       `chips were ${JSON.stringify(chips)}`);
    ok(chips[0][1] === 'true', 'None should be pressed for a container in no folder');

    await clickChip('AI');
    await page.waitForFunction(() => {
      const f = window.SimpleFolders.store.folderOf('immich');
      return f && f.id === 'f-ai';
    }, { timeout: 5000 });
    ok(!(await page.$('.sf-ctm')), 'choosing a chip should close the popover');

    await openContainer('immich');
    const pressed = await page.$eval('.sf-ctm-chip[aria-pressed="true"]', (n) => n.textContent.trim());
    ok(pressed === 'AI', `pressed chip was "${pressed}"`);
    await clickChip('None');
    await page.waitForFunction(() => !window.SimpleFolders.store.folderOf('immich'), { timeout: 5000 });
    ok(await folderOf('immich') === null, 'None should take it out of its folder');
  }),

  t('force update on one container asks first', async () => {
    await fresh();
    await openContainer('plex');
    await page.evaluate(() => document.querySelector('.sf-ctm-risk.sf-ctm-warn').click());
    await page.waitForSelector('.sf-dialog', { timeout: 3000 });
    const title = await text('.sf-dialog-title');
    ok(title === 'Force update “plex”?', `title was: ${title}`);
    ok(!(await page.$('.sf-panel')), 'nothing should run before confirming');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
  }),

  t('the popover names the running job and greys Docker actions', async () => {
    await fresh();
    /* Hold a job open through the job engine itself: with HARNESS_LATENCY
     * at 0 a real one can finish before the popover is read. */
    await page.evaluate(() => {
      const hold = new Promise((resolve) => { window.__sfRelease = resolve; });
      window.SimpleFolders.jobs.run('Stopping Media', ['plex'],
        [{ name: 'plex', note: 'stopping', run: () => hold }]);
    });
    await page.waitForSelector('.sf-panel', { timeout: 3000 });

    await page.evaluate(() => document.querySelector('[aria-label^="Actions for nextcloud,"]').click());
    await page.waitForSelector('.sf-ctm', { timeout: 3000 });
    const note = await text('.sf-ctm-busy');
    ok(note === 'Stopping Media. Docker actions are off until it finishes.', `note was: ${note}`);

    const enabled = await page.$$eval('.sf-ctm-act:not([disabled]), .sf-ctm-risk:not([disabled]), .sf-ctm-go:not([disabled])',
      (n) => n.map((b) => b.textContent.trim()));
    ok(JSON.stringify(enabled) === '["WebUI"]', `still enabled while busy: ${JSON.stringify(enabled)}`);
    const chips = await page.$$eval('.sf-ctm-chip:not([disabled])', (n) => n.map((b) => b.textContent.trim()));
    ok(JSON.stringify(chips) === '["None"]', `chips still enabled while busy: ${JSON.stringify(chips)}`);
    await settle();
    await shot('04c-container-popover-busy');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__sfRelease());
  }),

  t('Tab moves between popover groups, arrows within, and Escape returns focus', async () => {
    await fresh();
    const focused = () => page.evaluate(() => {
      const a = document.activeElement;
      return a.getAttribute('aria-label') || a.textContent.trim();
    });

    await page.focus('[aria-label^="Actions for plex,"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.sf-ctm', { timeout: 3000 });

    ok(await focused() === 'Stop', `first focus was "${await focused()}"`);
    await page.keyboard.press('ArrowRight');
    ok(await focused() === 'Restart', `ArrowRight went to "${await focused()}"`);
    await page.keyboard.press('Tab');
    ok(await focused() === 'Console', `Tab went to "${await focused()}"`);
    await page.keyboard.press('ArrowDown');
    ok(await focused() === 'Logs', `ArrowDown went to "${await focused()}"`);
    await page.keyboard.press('Tab');
    ok(await focused() === 'Details', `Tab went to "${await focused()}"`);
    await page.keyboard.press('Tab');
    ok(await focused() === 'Media', `the chips should open on the current folder, got "${await focused()}"`);
    await page.keyboard.press('Tab');
    ok(await focused() === 'Force update…', `Tab went to "${await focused()}"`);
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    ok(await focused() === 'Media', `Shift+Tab went to "${await focused()}"`);

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sf-ctm'), { timeout: 3000 });
    ok((await focused()).startsWith('Actions for plex'), `Escape left focus on "${await focused()}"`);

    /* Tab past the last group leaves, as leaving a menu does. */
    await page.keyboard.press('Enter');
    await page.waitForSelector('.sf-ctm', { timeout: 3000 });
    for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
    await page.waitForFunction(() => !document.querySelector('.sf-ctm'), { timeout: 3000 });
    ok((await focused()).startsWith('Actions for plex'), `Tab out left focus on "${await focused()}"`);
  }),

  t('the folder popover keeps its slots, counts what each acts on and greys the rest', async () => {
    await fresh();
    const read = () => page.$eval('.sf-fm', (pop) => ({
      name: pop.querySelector('.sf-ctm-name').textContent,
      meta: pop.querySelector('.sf-ctm-image').textContent,
      pill: pop.querySelector('.sf-ctm-state').textContent.trim(),
      segs: pop.querySelectorAll('.sf-fm-seg').length,
      banner: (pop.querySelector('.sf-ctm-update-text') || {}).textContent || null,
      strip: [...pop.querySelectorAll('.sf-fm-act')].map((b) =>
        [b.querySelector('.sf-fm-act-label').textContent, b.querySelector('.sf-fm-count').textContent, !b.disabled]),
      list: [...pop.querySelectorAll('.sf-ctm-list .sf-menu-label')].map((n) => n.textContent),
      position: pop.querySelector('.sf-fm-pos-value').textContent,
      moves: [...pop.querySelectorAll('.sf-fm-move')].map((b) => !b.disabled),
      chips: [...pop.querySelectorAll('.sf-fm-web-chip')].map((b) =>
        [b.querySelector('.sf-ctm-chip-name').textContent, !b.disabled]),
      foot: [...pop.querySelectorAll('.sf-ctm-risk')].map((b) => [b.textContent.trim(), !b.disabled])
    }));
    const cases = [
      ['f-media', {
        name: 'Media', meta: '5 s apart', pill: '4 running', segs: 5, banner: '2 updates ready',
        strip: [['Start all', '1 stopped', true], ['Stop all', '4 up', true],
                ['Restart all', '4 running', true], ['Pause all', '4 running', true]],
        list: ['Check for updates', 'Edit folder…', 'Schedule…'], position: '1st of 3', moves: [false, true],
        chips: [['plex', true], ['qbittorrent', true], ['prowlarr', false], ['sonarr', true], ['radarr', true]],
        foot: [['Force update all…', true], ['Delete folder…', true]] }],
      ['f-home', {
        name: 'Smart home', meta: '10 s apart', pill: '2 running', segs: 3, banner: '1 update ready',
        strip: [['Start all', 'all up', false], ['Stop all', '3 up', true],
                ['Restart all', '2 running', true], ['Resume all', '1 paused', true]],
        list: ['Check for updates', 'Edit folder…', 'Schedule…'], position: '2nd of 3', moves: [true, true],
        chips: [['zigbee2mqtt', false], ['homeassistant', true]],
        foot: [['Force update all…', true], ['Delete folder…', true]] }],
      ['f-ai', {
        name: 'AI', meta: 'no delay', pill: '2 running', segs: 2, banner: null,
        strip: [['Start all', 'all up', false], ['Stop all', '2 up', true],
                ['Restart all', '2 running', true], ['Pause all', '2 running', true]],
        list: ['Check for updates', 'Edit folder…', 'Schedule…'], position: '3rd of 3', moves: [true, false],
        chips: [['open-webui', true]],
        foot: [['Force update all…', true], ['Delete folder…', true]] }]
    ];
    for (const [id, want] of cases) {
      await page.click(`.sf-row-folder[data-folder="${id}"] .sf-folder-icon`);
      await page.waitForSelector('.sf-fm', { timeout: 3000 });
      const got = await read();
      ok(JSON.stringify(got) === JSON.stringify(want), `${id}: popover was ${JSON.stringify(got)}`);
      if (id === 'f-media') { await settle(); await shot('05-folder-popover'); }
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.sf-fm'), { timeout: 3000 });
    }

    /* Rules must show in the dark themes, where --sf-border-soft equals the
     * popover's own background. */
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm');
    const [rule, bg] = await page.$eval('.sf-fm', (m) => [
      getComputedStyle(m.querySelector('.sf-ctm-list')).borderTopColor,
      getComputedStyle(m).backgroundColor
    ]);
    ok(rule !== bg, `the rule is the popover's own colour (${rule})`);
  }),

  t('a WebUI chip opens that one WebUI', async () => {
    await fresh();
    await page.evaluate(() => {
      window.__opened = [];
      window.open = (url) => { window.__opened.push(url); return null; };
    });
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm', { timeout: 3000 });
    await clickFolderControl('sonarr');
    const opened = await page.evaluate(() => window.__opened);
    ok(JSON.stringify(opened) === '["http://tower:8989"]', `opened ${JSON.stringify(opened)}`);
    ok(!(await page.$('.sf-fm')), 'choosing a WebUI should close the popover');
  }),

  t('the folder popover moves its folder down and back up', async () => {
    await fresh();
    const order = () => page.evaluate(() => window.SimpleFolders.store.state.folders.map((f) => f.id).join(','));
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm', { timeout: 3000 });
    await page.click('[aria-label="Move Media down"]');
    await page.waitForFunction(() =>
      window.SimpleFolders.store.state.folders.map((f) => f.id).join(',') === 'f-home,f-media,f-ai', { timeout: 5000 });

    await page.click('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm', { timeout: 3000 });
    ok(await text('.sf-fm-pos-value') === '2nd of 3', `position read ${await text('.sf-fm-pos-value')}`);
    await page.click('[aria-label="Move Media up"]');
    await page.waitForFunction(() =>
      window.SimpleFolders.store.state.folders.map((f) => f.id).join(',') === 'f-media,f-home,f-ai', { timeout: 5000 });
    ok(await order() === 'f-media,f-home,f-ai', 'Media should be first again');
  }),

  t('the folder popover names the running job and greys Docker actions', async () => {
    await fresh();
    await page.evaluate(() => {
      const hold = new Promise((resolve) => { window.__sfRelease = resolve; });
      window.SimpleFolders.jobs.run('Stopping Media', ['plex'],
        [{ name: 'plex', note: 'stopping', run: () => hold }]);
    });
    await page.waitForSelector('.sf-panel', { timeout: 3000 });

    await page.evaluate(() =>
      document.querySelector('.sf-row-folder[data-folder="f-home"] .sf-folder-icon').click());
    await page.waitForSelector('.sf-fm', { timeout: 3000 });
    const note = await text('.sf-fm .sf-ctm-busy');
    ok(note === 'Stopping Media. Docker actions are off until it finishes.', `note was: ${note}`);

    const enabled = await page.$$eval('.sf-fm button:not([disabled])', (n) => n.map((b) =>
      b.getAttribute('aria-label') || (b.querySelector('.sf-ctm-chip-name, .sf-menu-label') || b).textContent.trim()));
    ok(JSON.stringify(enabled) === '["Edit folder…","Schedule…","Move Smart home up","Move Smart home down","homeassistant"]',
       `still enabled while busy: ${JSON.stringify(enabled)}`);
    await settle();
    await shot('05b-folder-popover-busy');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__sfRelease());
  }),

  t('Tab moves between folder popover groups and past the last one leaves', async () => {
    await fresh();
    const focused = () => page.evaluate(() => {
      const a = document.activeElement;
      const label = a.querySelector && a.querySelector('.sf-ctm-chip-name, .sf-menu-label');
      return a.getAttribute('aria-label') || (label || a).textContent.trim();
    });

    await page.focus('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.sf-fm', { timeout: 3000 });

    const path = [];
    path.push(await focused());
    for (const key of ['Tab', 'ArrowRight', 'Tab', 'ArrowDown', 'Tab', 'Tab', 'ArrowRight', 'Tab']) {
      await page.keyboard.press(key);
      path.push(await focused());
    }
    const want = ['Update', 'Start all, 1 stopped', 'Stop all, 4 up', 'Check for updates', 'Edit folder…',
                  'Move Media down', 'plex', 'qbittorrent', 'Force update all…'];
    ok(JSON.stringify(path) === JSON.stringify(want), `focus went ${JSON.stringify(path)}`);

    await page.keyboard.press('Tab');
    await page.waitForFunction(() => !document.querySelector('.sf-fm'), { timeout: 3000 });
    ok(await focused() === 'Commands for folder Media', `Tab out left focus on "${await focused()}"`);
  }),

  t('the folder popover fits a phone screen', async () => {
    await page.setViewport({ width: 390, height: 844, isMobile: true });
    await fresh();
    for (const where of ['.sf-folder-icon', '.sf-cell-menu .sf-kebab']) {
      await page.evaluate((sel) =>
        document.querySelector(`.sf-row-folder[data-folder="f-media"] ${sel}`).click(), where);
      await page.waitForSelector('.sf-fm', { timeout: 3000 });
      const box = await page.$eval('.sf-fm', (n) => {
        const r = n.getBoundingClientRect();
        return { left: r.left, right: r.right, width: innerWidth, scrolls: n.scrollHeight > n.clientHeight };
      });
      ok(box.left >= 8 && box.right <= box.width - 8, `${where}: popover spans ${box.left}-${box.right} of ${box.width}`);
      if (where === '.sf-folder-icon') { await settle(); await shot('05c-folder-popover-phone'); }
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.sf-fm'), { timeout: 3000 });
    }
    await page.setViewport({ width: 1440, height: 1000, isMobile: false });
  }),

  t('Escape closes the menu and returns focus to its trigger', async () => {
    await fresh();
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.waitForSelector('.sf-menu');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sf-menu'), { timeout: 3000 });
    const focused = await page.evaluate(() => document.activeElement.className);
    ok(focused.includes('sf-folder-icon'), `focus went to "${focused}"`);
  }),

  t('unfolding shows member rows with start-order numbers', async () => {
    await fresh('&folded=all');
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-chevron');
    await page.waitForFunction(() => document.querySelectorAll('.sf-row-ct').length === 11,
                               { timeout: 3000 });
    const orders = await page.$$eval('.sf-row-ct.is-nested .sf-order', (n) => n.map((x) => x.textContent));
    ok(JSON.stringify(orders) === '["1","2","3","4","5"]', `order numbers were ${JSON.stringify(orders)}`);
    await shot('06-unfolded');
  }),

  t('the filter matches folders and containers (spec 10)', async () => {
    await fresh('&folded=all');
    await page.type('.sf-filter-input', 'sonarr');
    await page.waitForFunction(
      () => document.querySelectorAll('.sf-row-folder').length === 1, { timeout: 3000 });

    /* The folder name does not match, so only the matching member shows -
     * and while filtering every visible folder is unfolded. */
    ok(await count('.sf-row-ct') === 1, 'expected exactly the matching container');
    ok(await text('.sf-row-ct .sf-ct-name') === 'sonarr', 'wrong container shown');

    await page.$eval('.sf-filter-input', (n) => { n.value = ''; });
    await page.type('.sf-filter-input', 'zzzz');
    await page.waitForSelector('.sf-notice', { timeout: 3000 });
    ok((await text('.sf-notice')).includes('Nothing matches'), 'missing the empty-result notice');
    await shot('07-filter');
  }),

  t('Classic view restores Unraid\'s own table', async () => {
    await fresh();
    ok(await page.$eval('#docker_containers', (n) => getComputedStyle(n).display) === 'none',
       'the native table should start hidden');

    await page.click('.sf-classic input');
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector('#docker_containers')).display !== 'none',
      { timeout: 3000 });

    ok(await count('.sf-card') === 0, 'our table should be gone in classic view');
    ok(await count('#docker_list tr') === 16, 'the native table should still be populated');
    await shot('08-classic');
  }),

  t('deleting a folder asks first and never touches containers', async () => {
    await fresh();
    const before = await count('.sf-row-ct');

    await page.click('.sf-row-folder[data-folder="f-ai"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm');
    await clickFolderControl('Delete folder…');

    await page.waitForSelector('.sf-dialog', { timeout: 3000 });
    const body = await text('.sf-dialog-text');
    ok(body.includes('keep running'), `confirmation body was: ${body}`);
    await shot('09-delete-confirm');

    await clickButton('.sf-dialog-foot', 'Delete folder');
    await page.waitForFunction(
      () => document.querySelectorAll('.sf-row-folder').length === 2, { timeout: 5000 });

    ok(await count('.sf-row-ct') === before, 'container count changed - containers were touched');
    const loose = await page.$$eval('.sf-section-text', (n) => n.map((x) => x.textContent));
    ok(loose.includes('Not in a folder'), 'the orphaned containers should move to "Not in a folder"');
  }),

  t('force update warns and lists each member', async () => {
    await fresh();
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm');
    await clickFolderControl('Force update all…');

    await page.waitForSelector('.sf-dialog', { timeout: 3000 });
    const title = await text('.sf-dialog-title');
    ok(title.includes('Force update 5 containers'), `title was: ${title}`);

    const notes = await page.$$eval('.sf-confirm-note', (n) => n.map((x) => x.textContent));
    ok(notes.filter((x) => x === 'update ready').length === 2, 'expected 2 members with updates');
    ok(notes.filter((x) => x === 'already up to date').length === 3, 'expected 3 up-to-date members');
    await shot('10-force-update-confirm');
    await page.keyboard.press('Escape');
  }),

  t('the folder editor opens with a live preview and validates the name', async () => {
    await fresh();
    await clickButton('.sf-head-actions', '+ New folder');
    await page.waitForSelector('.sf-dialog', { timeout: 3000 });

    ok(await text('.sf-dialog-title') === 'New folder', 'wrong dialog title');
    ok(await text('.sf-ed-preview-row .sf-folder-name') === 'Untitled folder',
       'preview should show a placeholder name');

    /* Empty name is refused. */
    ok(await page.$eval('.sf-dialog-foot .sf-btn-primary', (n) => n.disabled),
       'Create should be disabled with an empty name');

    /* A duplicate is reported, not silently accepted. */
    await page.type('#sf-ed-name', 'Media');
    await page.waitForFunction(
      () => document.querySelector('#sf-ed-name-error').textContent.includes('already uses'),
      { timeout: 3000 });

    await page.$eval('#sf-ed-name', (n) => { n.value = ''; });
    await page.type('#sf-ed-name', 'Cloud');
    await page.waitForFunction(
      () => document.querySelector('#sf-ed-name-error').textContent === '', { timeout: 3000 });

    /* Picking members updates the preview and the start order. */
    await tickMembers(['nextcloud', 'mariadb', 'redis']);
    await page.waitForFunction(
      () => document.querySelectorAll('.sf-order-row').length === 3, { timeout: 3000 });
    await shot('11-editor');
  }),

  t('a container moves between folders, and only one folder holds it', async () => {
    await fresh();
    await clickButton('.sf-head-actions', '+ New folder');
    await page.waitForSelector('.sf-dialog');
    await page.type('#sf-ed-name', 'Cloud');

    /* sonarr is in Media; ticking it here must show that it will move. */
    await tickMembers(['sonarr']);
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('.sf-ct-opt')]
        .find((r) => r.querySelector('.sf-ct-opt-name').textContent === 'sonarr');
      return row && /moves from Media/.test(row.textContent);
    }, { timeout: 3000 });

    await clickButton('.sf-dialog-foot', 'Create folder');
    await page.waitForFunction(
      () => document.querySelectorAll('.sf-row-folder').length === 4, { timeout: 5000 });

    const owners = await page.evaluate(async () => {
      const r = await fetch('/plugins/simple.folders/include/Data.php');
      const d = await r.json();
      return d.folders.filter((f) => f.resolved.includes('sonarr')).map((f) => f.name);
    });
    ok(JSON.stringify(owners) === '["Cloud"]', `sonarr is in ${JSON.stringify(owners)}`);
    await shot('12-after-create');
  }),

  t('bulk stop runs sequentially in reverse order with a progress panel', async () => {
    await fresh();
    await page.click('.sf-row-folder[data-folder="f-ai"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm');
    await clickFolderControl('Stop all');

    await page.waitForSelector('.sf-panel', { timeout: 3000 });
    ok((await text('.sf-panel-title')) === 'Stopping AI', 'wrong panel title');

    /* reverseStop is on for this folder, so open-webui stops before ollama. */
    const order = await page.$$eval('.sf-panel-name', (n) => n.map((x) => x.textContent));
    ok(JSON.stringify(order) === '["ollama","open-webui"]',
       `panel listed ${JSON.stringify(order)}`);
    await shot('13-progress');

    await page.waitForFunction(
      () => document.querySelector('.sf-panel-foot') !== null, { timeout: 30000 });
    const summary = await text('.sf-panel-foot span');
    ok(summary.includes('stopped'), `summary was: ${summary}`);

    const states = await page.evaluate(async () => {
      const r = await fetch('/plugins/simple.folders/include/Data.php');
      const d = await r.json();
      return d.containers.filter((c) => ['ollama', 'open-webui'].includes(c.name)).map((c) => c.state);
    });
    ok(states.every((s) => s === 'stopped'), `states after stop: ${states}`);
  }),

  t('a second job is refused while one is running', async () => {
    await fresh();
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm');
    await clickFolderControl('Stop all');
    await page.waitForSelector('.sf-panel', { timeout: 3000 });

    /* Every docker action is disabled while a job runs (spec 6).
     * Click through evaluate: the table re-renders as containers report busy,
     * so a handle resolved a moment ago may already be detached. */
    await page.evaluate(() =>
      document.querySelector('.sf-row-folder[data-folder="f-home"] .sf-folder-icon').click());
    await page.waitForSelector('.sf-fm', { timeout: 3000 });
    const live = await page.$$eval('.sf-fm .sf-fm-act:not([disabled])', (n) => n.length);
    ok(live === 0, `${live} bulk actions still enabled while a job runs`);
    await page.keyboard.press('Escape');
  }),

  /* The harness loads Unraid's own element styling (see
   * harness/mock/webGui/styles/unraid-base-excerpt.css). Its "button" rule
   * repaints every control - uppercase, letter-spacing, min-width 86px, an
   * orange border - and on a real server it did exactly that. The cure is
   * Unraid's .unapi opt-out; this test fails if that ever comes off. */
  t('Unraid\'s element styling does not leak into the plugin', async () => {
    await fresh('&folded=all');

    const host = await page.$eval('#sf-root', (n) => n.className);
    ok(/\bunapi\b/.test(host), `#sf-root must carry "unapi", had "${host}"`);

    const probe = (sel) => page.$eval(sel, (n) => {
      const s = getComputedStyle(n);
      return {
        transform: s.textTransform,
        minWidth: s.minWidth,
        spacing: s.letterSpacing,
        borderTop: s.borderTopWidth,
        marginRight: s.marginRight
      };
    });

    for (const sel of ['.sf-kebab', '.sf-chevron', '.sf-switch', '.sf-strip-btn']) {
      const got = await probe(sel);
      ok(got.transform === 'none', `${sel} is ${got.transform}, Unraid's uppercase leaked in`);
      ok(got.minWidth !== '86px', `${sel} picked up Unraid's min-width:86px`);
      ok(got.spacing === 'normal', `${sel} picked up Unraid's letter-spacing`);
      ok(got.borderTop === '0px', `${sel} picked up Unraid's button border (${got.borderTop})`);
    }

    /* Our own buttons must keep the styling we gave them. */
    const primary = await page.$eval('.sf-btn-primary', (n) => {
      const s = getComputedStyle(n);
      return { bg: s.backgroundColor, border: s.borderTopWidth, transform: s.textTransform };
    });
    ok(primary.border === '1px', `the primary button lost its border (${primary.border})`);
    ok(primary.transform === 'none', 'the primary button got uppercased');
    ok(primary.bg !== 'rgba(0, 0, 0, 0)', 'the primary button lost its background');

    /* And the menu, which lives outside #sf-root in the overlay layer. */
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-folder-icon');
    await page.waitForSelector('.sf-menu');
    const item = await page.$eval('.sf-menu-item', (n) => {
      const s = getComputedStyle(n);
      return { transform: s.textTransform, minWidth: s.minWidth, border: s.borderTopWidth };
    });
    ok(item.transform === 'none', 'menu items got uppercased by Unraid');
    ok(item.minWidth !== '86px', 'menu items picked up Unraid min-width');
    ok(item.border === '0px', `menu items picked up Unraid's border (${item.border})`);
    await page.keyboard.press('Escape');
    await shot('14-no-style-leak');
  }),

  t('the page shows a single heading, not three', async () => {
    await fresh();
    /* Unraid prints "Docker Containers" above; the plugin must not add its
     * own "Simple Folders" section bar or repeat "Containers". */
    ok(await count('.sf-eyebrow') === 0, 'the UNRAID-DOCKER eyebrow should be gone');
    ok(await count('.sf-title') === 0, 'the duplicate "Containers" heading should be gone');
    ok(await count('.sf-summary') === 1, 'the summary line should remain');
    const summary = await text('.sf-summary');
    ok(/containers/.test(summary), `summary was: ${summary}`);
  }),

  /* The live CPU/memory stream republishes about once a second. It used to
   * trigger a full redraw, which reset the card's horizontal scroll - on a
   * phone the table snapped back to the left every second. */
  t('a live stats update does not reset the horizontal scroll', async () => {
    await page.setViewport({ width: 420, height: 820, isMobile: true });
    /* Note: no nostream here - the live channel has to be running. */
    await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });
    await page.goto(`${BASE}/?folded=all`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.sf-card');

    await page.$eval('.sf-card', (n) => { n.scrollLeft = 400; });
    const before = await page.$eval('.sf-card', (n) => n.scrollLeft);
    ok(before > 0, 'could not scroll the card sideways to begin with');

    /* Count table rebuilds. Scroll position alone is not enough of a test:
     * app.js also restores scrollLeft around a redraw, so the symptom is
     * masked even when the table IS being thrown away every second. What
     * must be true is that a live tick does not rebuild the table at all. */
    await page.evaluate(() => {
      window.__rebuilds = 0;
      const root = document.getElementById('sf-root');
      new MutationObserver((records) => {
        for (const r of records) {
          for (const node of r.removedNodes) {
            if (node.nodeType === 1 && node.classList.contains('sf-card')) window.__rebuilds++;
          }
        }
      }).observe(root, { childList: true });
    });

    /* Long enough for several dockerload ticks and one data poll. */
    await new Promise((r) => setTimeout(r, 6500));

    const rebuilds = await page.evaluate(() => window.__rebuilds);
    /* ~6 live ticks happen in that window. Only the 5s data poll may redraw,
     * so anything above a couple means live updates are redrawing again. */
    ok(rebuilds <= 2, `the table was rebuilt ${rebuilds} times in 6.5s`);

    const after = await page.$eval('.sf-card', (n) => n.scrollLeft);
    ok(after === before, `scroll moved from ${before} to ${after}`);

    /* And the live figures must actually still be arriving. */
    const cpu = await page.$$eval('.sf-cell-cpu', (n) => n.map((x) => x.textContent));
    ok(cpu.some((v) => v !== '\u2014'), 'no live CPU values arrived at all');

    await page.setViewport({ width: 1440, height: 1000, isMobile: false });
  }),

  t('typing in the filter survives a background refresh', async () => {
    await fresh();
    await page.focus('.sf-filter-input');
    await page.type('.sf-filter-input', 'son');
    await new Promise((r) => setTimeout(r, 5600));   // past one poll
    const focused = await page.evaluate(() =>
      document.activeElement && document.activeElement.className);
    ok(/sf-filter-input/.test(focused || ''), `focus moved to "${focused}"`);
    ok(await page.$eval('.sf-filter-input', (n) => n.value) === 'son', 'the typed text was lost');
  }),

  t('the table reaches both screen edges on a phone', async () => {
    await page.setViewport({ width: 420, height: 820, isMobile: true });
    await fresh('&folded=all');

    const box = await page.$eval('.sf-card', (n) => {
      const r = n.getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width };
    });
    ok(Math.abs(box.left) <= 1, `card starts ${box.left}px from the left edge`);
    ok(Math.abs(box.right - 420) <= 1, `card ends at ${box.right}px, viewport is 420px`);

    /* The table itself stays wide and scrollable - that is the design. */
    const scrollable = await page.$eval('.sf-card', (n) => n.scrollWidth > n.clientWidth);
    ok(scrollable, 'the card should scroll horizontally on a phone');

    /* ...and the page itself must not scroll sideways. */
    const bodyOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(bodyOverflow <= 1, `the page itself scrolls sideways by ${bodyOverflow}px`);

    await shot('15-mobile');
    await page.setViewport({ width: 1440, height: 1000, isMobile: false });
  }),

  t('the action bar carries every classic Docker action', async () => {
    await fresh();
    ok(await count('.sf-tip') === 0, 'the old tip line should be gone');
    ok(await count('.sf-actionbar') === 1, 'the action bar should be present');

    ok((await text('.sf-grouplbl')) === 'All containers',
       'the lifecycle group must state its scope');

    const labels = await page.$$eval('.sf-actionbar button',
      (n) => n.map((b) => (b.textContent || b.getAttribute('aria-label') || '').trim()));

    for (const want of ['Add container', 'Start', 'Stop', 'Pause', 'Resume', 'Check']) {
      ok(labels.some((l) => l === want), `action bar is missing "${want}" (had ${JSON.stringify(labels)})`);
    }
    ok(labels.some((l) => /^Update/.test(l)), 'action bar is missing Update');

    /* Container size is the one classic action kept in the overflow. */
    await page.click('.sf-actionbar .sf-act');
    await page.waitForSelector('.sf-menu', { timeout: 3000 });
    const items = await page.$$eval('.sf-menu-item .sf-menu-label', (n) => n.map((x) => x.textContent));
    ok(items.some((i) => /Container size/.test(i)), `overflow was ${JSON.stringify(items)}`);
    await page.keyboard.press('Escape');

    await shot('16-action-bar');
  }),

  t('Add container uses Unraid\'s brand orange', async () => {
    await fresh();
    const style = await page.$eval('.sf-chip-brand', (n) => {
      const s = getComputedStyle(n);
      return { bg: s.backgroundColor, color: s.color };
    });
    /* #ff8c2f - --orange-500 in the webGUI palette. */
    ok(style.bg === 'rgb(255, 140, 47)', `background was ${style.bg}`);
    /* Near-black, not white: white on this orange is 2.32:1. */
    ok(style.color !== 'rgb(255, 255, 255)', 'the label must not be white on orange');
  }),

  t('Stop all and Pause all confirm before acting', async () => {
    await fresh();
    const before = await page.evaluate(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.stats.running;
    });

    await clickButton('.sf-seggroup', 'Stop');
    await page.waitForSelector('.sf-dialog', { timeout: 3000 });
    const title = await text('.sf-dialog-title');
    ok(/every container/i.test(title), `confirmation title was: ${title}`);

    /* Cancelling must change nothing. */
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
    const after = await page.evaluate(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.stats.running;
    });
    ok(after === before, `cancelling stopped containers anyway (${before} -> ${after})`);
    await shot('17-stop-all-confirm');
  }),

  t('a global stop runs in reverse boot order', async () => {
    await fresh();
    await clickButton('.sf-seggroup', 'Stop');
    await page.waitForSelector('.sf-dialog');
    await page.evaluate(() => {
      [...document.querySelectorAll('.sf-dialog-foot button')]
        .find((b) => /^Stop all/.test(b.textContent.trim())).click();
    });

    await page.waitForSelector('.sf-panel', { timeout: 3000 });
    const listed = await page.$$eval('.sf-panel-name', (n) => n.map((x) => x.textContent));
    ok(listed.length > 1, 'expected several containers in the job');

    await page.waitForFunction(() => document.querySelector('.sf-panel-foot') !== null,
                               { timeout: 60000 });
    const running = await page.evaluate(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.stats.running;
    });
    ok(running === 0, `${running} containers still running after Stop all`);
  }),

  /* The first version guessed "<name>.svg" on both CDNs and rendered an
   * <img> without checking it existed: a name neither library carries gave
   * a row of broken images, and a name they did carry still only offered
   * three. The search now queries each catalogue's published index. */
  t('icon search returns real matches, never broken images', async () => {
    await fresh();
    await clickButton('.sf-head-actions', '+ New folder');
    await page.waitForSelector('.sf-dialog');

    await page.$$eval('.sf-tab', (tabs) =>
      tabs.find((t) => t.textContent.trim() === 'From the web').click());
    await page.waitForSelector('.sf-icon-results', { timeout: 3000 });

    /* A term both libraries carry: many results, exact match first. */
    const search = '.sf-ed-icon-panel input[type="search"]';
    await page.$eval(search, (n) => { n.value = ''; });
    await page.type(search, 'plex');
    await page.waitForFunction(
      () => document.querySelectorAll('.sf-icon-card').length > 4, { timeout: 6000 });

    const cards = await page.$$eval('.sf-icon-card .sf-icon-card-file', (n) => n.map((x) => x.textContent));
    ok(cards.length > 4, `only ${cards.length} results for "plex"`);
    ok(cards[0] === 'plex.svg', `first result was ${cards[0]}, expected the exact match`);

    /* Every preview must actually load - no broken images. */
    const broken = await page.$$eval('.sf-icon-card img',
      (imgs) => imgs.filter((i) => i.complete && i.naturalWidth === 0).length);
    ok(broken === 0, `${broken} preview images failed to load`);

    /* A term neither library carries: say so, and offer the monogram. */
    await page.$eval(search, (n) => { n.value = ''; });
    await page.type(search, 'cobra');
    await page.waitForFunction(
      () => /No icon named/.test(document.querySelector('.sf-icon-results').textContent),
      { timeout: 6000 });

    const after = await page.$$eval('.sf-icon-card .sf-icon-card-name', (n) => n.map((x) => x.textContent));
    ok(JSON.stringify(after) === '["Generated"]',
       `expected only the monogram, got ${JSON.stringify(after)}`);
    const stillBroken = await page.$$eval('.sf-icon-card img',
      (imgs) => imgs.filter((i) => i.complete && i.naturalWidth === 0).length);
    ok(stillBroken === 0, 'a broken image was rendered for a term with no matches');

    await shot('18-icon-search');
    await page.keyboard.press('Escape');
  }),

  /* 100vh is the viewport without the browser's retractable chrome, so on a
   * browser with the URL bar at the bottom the dialog's footer buttons end
   * up behind it. */
  t('dialog buttons stay on screen when the viewport is short', async () => {
    await page.setViewport({ width: 420, height: 600, isMobile: true });
    await fresh();
    await clickButton('.sf-head-actions', '+ New folder');
    await page.waitForSelector('.sf-dialog');

    const fit = await page.evaluate(() => {
      const foot = document.querySelector('.sf-dialog-foot');
      const r = foot.getBoundingClientRect();
      return { bottom: r.bottom, viewport: window.innerHeight, visible: r.height > 0 };
    });
    ok(fit.visible, 'the dialog footer has no height');
    ok(fit.bottom <= fit.viewport + 1,
       `footer runs ${Math.round(fit.bottom - fit.viewport)}px past the bottom of the viewport`);

    /* Confirm the rule is actually dvh, not just vh that happens to match. */
    const usesDvh = await page.evaluate(() => {
      const css = [...document.styleSheets]
        .filter((s) => (s.href || '').includes('simple.folders'))
        .flatMap((s) => { try { return [...s.cssRules]; } catch (e) { return []; } })
        .map((r) => r.cssText).join('');
      return /dvh/.test(css);
    });
    ok(usesDvh, 'no dvh units found - the fix is not in the stylesheets');

    await shot('19-short-viewport');
    await page.keyboard.press('Escape');
    await page.setViewport({ width: 1440, height: 1000, isMobile: false });
  }),

  /* The plugin was called docker.folders before the rename. Container
   * templates carrying the old label must keep working, or renaming the
   * plugin silently empties people's folders. */
  t('the pre-rename docker.folders label still assigns a container', async () => {
    await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });

    for (const [key, value] of [['docker.folders', 'f-ai'], ['simple.folders', '']]) {
      await page.goto(
        `${BASE}/_label?container=immich&key=${encodeURIComponent(key)}&value=${encodeURIComponent(value)}`,
        { waitUntil: 'domcontentloaded' });
    }

    const owner = await page.evaluate(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      const f = d.folders.find((x) => x.resolved.includes('immich'));
      return f ? f.name : null;
    });
    ok(owner === 'AI', `immich landed in ${owner}, expected AI via the legacy label`);

    /* And the current label works the same way. */
    await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });
    await page.goto(`${BASE}/_label?container=immich&key=simple.folders&value=f-media`,
                    { waitUntil: 'domcontentloaded' });
    const owner2 = await page.evaluate(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      const f = d.folders.find((x) => x.resolved.includes('immich'));
      return f ? f.name : null;
    });
    ok(owner2 === 'Media', `immich landed in ${owner2}, expected Media`);
  }),

  t('dragging a container onto a folder row moves it there', async () => {
    await fresh('&folded=all');

    const before = await foldersNow();
    ok(before.find((f) => f.id === 'f-ai').members.length === 2, 'AI should start with 2');

    /* immich is loose; drop it on the AI folder row. */
    await dragGrip('.sf-row-ct[data-container="immich"]', '.sf-row-folder[data-folder="f-ai"]');
    await page.waitForFunction(() => !document.querySelector('.sf-drag-ghost'), { timeout: 3000 });

    await page.waitForFunction(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.folders.find((f) => f.id === 'f-ai').resolved.includes('immich');
    }, { timeout: 5000 });

    const after = await foldersNow();
    ok(after.find((f) => f.id === 'f-ai').members.includes('immich'), 'immich did not join AI');
    await shot('20-drag-into-folder');
  }),

  t('dragging a member out drops it back to "Not in a folder"', async () => {
    await fresh();   // expanded, so member rows are on screen

    await dragGrip('.sf-row-ct[data-container="ollama"]', '.sf-section');
    await page.waitForFunction(() => !document.querySelector('.sf-drag-ghost'), { timeout: 3000 });

    await page.waitForFunction(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.loose.includes('ollama');
    }, { timeout: 5000 });

    const after = await foldersNow();
    ok(!after.find((f) => f.id === 'f-ai').members.includes('ollama'), 'ollama is still in AI');
  }),

  t('dragging a member within its folder changes the start order', async () => {
    await fresh();

    const before = await foldersNow();
    const media = before.find((f) => f.id === 'f-media').members;
    ok(media[0] === 'plex', `expected plex first, got ${media[0]}`);

    /* Drag plex down past radarr, the last member. */
    await dragGrip('.sf-row-ct[data-container="plex"]',
                   '.sf-row-ct[data-container="radarr"]', 'bottom');
    await page.waitForFunction(() => !document.querySelector('.sf-drag-ghost'), { timeout: 3000 });

    await page.waitForFunction(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.folders.find((f) => f.id === 'f-media').resolved[0] !== 'plex';
    }, { timeout: 5000 });

    const after = (await foldersNow()).find((f) => f.id === 'f-media').members;
    ok(after.length === 5, `lost a member: ${JSON.stringify(after)}`);
    ok(after[after.length - 1] === 'plex', `plex should now be last, order is ${JSON.stringify(after)}`);
  }),

  t('dragging a folder reorders the folders', async () => {
    await fresh('&folded=all');

    const before = (await foldersNow()).map((f) => f.id);
    ok(before[0] === 'f-media', `expected Media first, got ${before[0]}`);

    /* Drag Media below AI, the last folder. */
    await dragGrip('.sf-row-folder[data-folder="f-media"]',
                   '.sf-row-folder[data-folder="f-ai"]', 'bottom');
    await page.waitForFunction(() => !document.querySelector('.sf-drag-ghost'), { timeout: 3000 });

    await page.waitForFunction(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.folders[0].id !== 'f-media';
    }, { timeout: 5000 });

    const after = (await foldersNow()).map((f) => f.id);
    ok(after.length === 3, `lost a folder: ${JSON.stringify(after)}`);
    ok(after[after.length - 1] === 'f-media', `Media should be last, order is ${JSON.stringify(after)}`);
  }),

  /* The grip was an 18px target that only appeared on hover, so the natural
   * thing to grab was the row itself or the container's icon. An icon is an
   * <img>, which browsers drag natively - a convincing drag that drops
   * nowhere, because none of our code ran. */
  t('a drag started from the row body works, not just the grip', async () => {
    await fresh('&folded=all');

    /* Grab the container's NAME - no grip, no button, just the row. */
    await dragGrip('.sf-row-ct[data-container="immich"]',
                   '.sf-row-folder[data-folder="f-ai"]', 'middle', '.sf-ct-name');
    await page.waitForFunction(() => !document.querySelector('.sf-drag-ghost'), { timeout: 3000 });

    await page.waitForFunction(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.folders.find((f) => f.id === 'f-ai').resolved.includes('immich');
    }, { timeout: 5000 });
    ok(true);
  }),

  /* On a laptop the obvious thing to grab is the container's icon, or a
   * folder's icon or name. All of those are <button>s, and the first cut
   * refused to drag from any button - so on a mouse the feature looked
   * dead, while a phone (grip only) worked. */
  t('a drag started from a container icon works', async () => {
    await fresh('&folded=all');
    await dragGrip('.sf-row-ct[data-container="immich"]',
                   '.sf-row-folder[data-folder="f-ai"]', 'middle', '.sf-ct-icon');
    await page.waitForFunction(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.folders.find((f) => f.id === 'f-ai').resolved.includes('immich');
    }, { timeout: 5000 });
    ok(true);
  }),

  t('a folder drags by its icon and by its name', async () => {
    for (const handle of ['.sf-folder-icon', '.sf-folder-name']) {
      await fresh('&folded=all');
      await dragGrip('.sf-row-folder[data-folder="f-media"]',
                     '.sf-row-folder[data-folder="f-ai"]', 'bottom', handle);
      await page.waitForFunction(async () => {
        const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
        return d.folders[d.folders.length - 1].id === 'f-media';
      }, { timeout: 5000 }).catch(() => {
        throw new Error(`dragging a folder by ${handle} did nothing`);
      });
    }
  }),

  t('a drag from an icon does not also open its menu', async () => {
    await fresh('&folded=all');
    await dragGrip('.sf-row-ct[data-container="immich"]',
                   '.sf-row-folder[data-folder="f-ai"]', 'middle', '.sf-ct-icon');
    await new Promise((r) => setTimeout(r, 300));
    ok(!(await page.$('.sf-menu')), 'the container menu opened after a drag');
  }),

  t('the table shows Container Port and LAN IP:Port', async () => {
    await fresh();

    const heads = await page.$$eval('.sf-row-head .sf-cell', (n) => n.map((x) => x.textContent.trim()));
    ok(heads.includes('Container Port'), `headers were ${JSON.stringify(heads)}`);
    ok(heads.includes('LAN IP:Port'), `headers were ${JSON.stringify(heads)}`);
    /* The vague single "Port" column is gone, not duplicated. */
    ok(!heads.includes('Port'), 'the old generic Port column is still there');

    const row = '.sf-row-ct[data-container="nextcloud"]';
    const cells = await page.$$eval(`${row} .sf-cell`, (n) => n.map((x) => x.textContent.trim()));
    ok(cells.some((c) => c === '443:TCP'), `no container port in ${JSON.stringify(cells)}`);
    ok(cells.some((c) => /^10\.0\.0\.10:443$/.test(c)), `no LAN address in ${JSON.stringify(cells)}`);

    /* A stopped container publishes nothing on the LAN. */
    const stopped = await page.$$eval('.sf-row-ct[data-container="immich"] .sf-cell',
      (n) => n.map((x) => x.textContent.trim()));
    ok(stopped.some((c) => c === '2283:TCP'), 'a stopped container should still show its container port');
    await shot('21-port-columns');
  }),

  t('dragging a loose container reorders it, like Unraid\'s own sort', async () => {
    await fresh('&folded=all');

    const looseNow = () => page.evaluate(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.loose;
    });

    const before = await looseNow();
    ok(before[0] === 'immich', `expected immich first, got ${before[0]}`);

    /* Drag the first loose container below the last one. */
    await dragGrip(`.sf-row-ct[data-container="${before[0]}"]`,
                   `.sf-row-ct[data-container="${before[before.length - 1]}"]`, 'bottom');
    await page.waitForFunction(() => !document.querySelector('.sf-drag-ghost'), { timeout: 3000 });

    await page.waitForFunction(async (was) => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.loose[0] !== was;
    }, { timeout: 5000 }, before[0]);

    const after = await looseNow();
    ok(after.length === before.length, `lost one: ${JSON.stringify(after)}`);
    ok(after[after.length - 1] === before[0],
       `${before[0]} should be last, order is ${JSON.stringify(after)}`);

    /* It must land in Unraid's own prefs file, and leave start order alone. */
    const stillLoose = await page.evaluate(async () => {
      const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
      return d.folders.every((f) => !f.resolved.includes('immich'));
    });
    ok(stillLoose, 'reordering pulled the container into a folder');
  }),

  t('the drag grip and the chevron sit level with each other', async () => {
    await fresh('&folded=all');

    const box = (sel) => page.$eval(sel, (n) => {
      const r = n.getBoundingClientRect();
      return { left: r.left, right: r.right, mid: r.top + r.height / 2, w: r.width, h: r.height };
    });

    const row = '.sf-row-folder[data-folder="f-media"]';
    const grip = await box(`${row} .sf-grip`);
    const chev = await box(`${row} .sf-chevron`);

    /* Same vertical centre... */
    ok(Math.abs(grip.mid - chev.mid) <= 1,
       `grip centre ${grip.mid} vs chevron ${chev.mid}`);
    /* ...side by side, not overlapping... */
    ok(grip.right <= chev.left + 1,
       `grip (ends ${grip.right}) overlaps the chevron (starts ${chev.left})`);
    /* ...and both still big enough to hit. */
    ok(grip.w >= 18 && grip.h >= 24, `grip is only ${grip.w}x${grip.h}`);
    ok(chev.w >= 24 && chev.h >= 24, `chevron is only ${chev.w}x${chev.h}`);

    /* A container row's grip lines up with the folder row's. */
    const ctGrip = await box('.sf-row-ct .sf-grip');
    ok(Math.abs(ctGrip.left - grip.left) <= 1,
       `grips not in one column: folder ${grip.left}, container ${ctGrip.left}`);

    await shot('22-tree-column');
  }),

  t('the browser cannot drag the artwork out from under the gesture', async () => {
    await fresh();
    const bad = await page.$$eval('#sf-root img', (imgs) => imgs
      .filter((i) => i.getAttribute('draggable') !== 'false'
                  && getComputedStyle(i).webkitUserDrag !== 'none')
      .map((i) => i.className));
    ok(bad.length === 0, `${bad.length} image(s) are still natively draggable: ${JSON.stringify(bad)}`);
  }),

  t('the autostart switch still toggles, and never drags the row', async () => {
    await fresh('&folded=all');
    const sel = '.sf-row-ct[data-container="mariadb"] .sf-switch';

    /* Swiping a toggle must not send the row somewhere. */
    const b = await (await page.$(sel)).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 60, b.y + 40, { steps: 8 });
    const ghost = await page.$('.sf-drag-ghost');
    await page.mouse.up();
    ok(!ghost, 'swiping the autostart switch started a row drag');

    /* And a plain click still works. */
    const before = await page.$eval(sel, (n) => n.getAttribute('aria-pressed'));
    await page.click(sel);
    await page.waitForFunction(
      (s, was) => document.querySelector(s).getAttribute('aria-pressed') !== was,
      { timeout: 5000 }, sel, before);
    ok(true);
  }),

  t('the stock Docker table is hidden before it can be seen', async () => {
    await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });
    await page.evaluateOnNewDocument(() => { try { localStorage.clear(); } catch (e) {} });

    /* Check at the earliest moment scripts can observe: the stock table must
     * already be hidden, before our first render - which is a fetch away. */
    await page.goto(`${BASE}/?nostream=1`, { waitUntil: 'domcontentloaded' });
    const early = await page.evaluate(() => ({
      taken: document.documentElement.classList.contains('sf-takeover'),
      display: getComputedStyle(document.querySelector('#docker_containers')).display,
      rendered: !!document.querySelector('.sf-card')
    }));
    ok(early.taken, 'html.sf-takeover was not set during parsing');
    ok(early.display === 'none', `the stock table was ${early.display} before our render`);

    await page.waitForSelector('.sf-card');

    /* And with Classic view on, it must NOT be hidden at any point.
     *
     * The flag has to be written from an init script, not with a plain
     * evaluate(): fresh() registers a localStorage.clear() via
     * evaluateOnNewDocument, those handlers persist for the rest of the
     * session and run on every navigation, so anything written beforehand
     * is wiped before the page's inline script can read it. Init scripts
     * run in registration order, so this one lands after the clears. */
    await page.evaluateOnNewDocument(() => {
      try { localStorage.setItem('simple.folders:classic', 'true'); } catch (e) {}
    });
    await page.goto(`${BASE}/?nostream=1`, { waitUntil: 'domcontentloaded' });
    const classic = await page.evaluate(() =>
      document.documentElement.classList.contains('sf-takeover'));
    ok(!classic, 'Classic view still hid the stock table on load');

    /* Leave the session clean for the tests that follow. */
    await page.evaluateOnNewDocument(() => {
      try { localStorage.removeItem('simple.folders:classic'); } catch (e) {}
    });
  }),

  t('every control is reachable by keyboard', async () => {
    await fresh('&folded=all');
    const reached = await page.evaluate(() => {
      const sel = 'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), [tabindex="0"]';
      return [...document.querySelector('#sf-root').querySelectorAll(sel)].length;
    });
    ok(reached > 20, `only ${reached} focusable controls found`);

    /* The chevron carries the expanded state, not a div with a click handler. */
    const aria = await page.$eval('.sf-chevron', (n) => n.getAttribute('aria-expanded'));
    ok(aria === 'false', `chevron aria-expanded was "${aria}"`);

    /* The folder switch uses aria-pressed="mixed" when members differ. */
    const mixed = await page.$eval('.sf-row-folder[data-folder="f-media"] .sf-switch',
      (n) => n.getAttribute('aria-pressed'));
    ok(mixed === 'mixed', `folder switch aria-pressed was "${mixed}"`);
  }),

  t('the folders table sits under Docker Containers, above Compose', async () => {
    await fresh('&compose=1');
    const order = await page.evaluate(() => {
      const titles = [...document.querySelectorAll('.title')];
      const root = document.getElementById('sf-root');
      const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return {
        titles: titles.map((n) => n.textContent.trim()),
        placed: titles.length === 2 && before(titles[0], root) && before(root, titles[1])
      };
    });
    ok(order.titles.join(' | ') === 'Docker Containers | Compose', `headings were: ${order.titles.join(' | ')}`);
    ok(order.placed, 'the folders table should sit between the two headings');
    await shot('23-compose-below');
  }),

  t('in tabbed view the folders table shows only under Docker Containers', async () => {
    await fresh('&compose=1&tabbed=1');
    const inPanel = await page.evaluate(() => {
      const panel = document.getElementById('docker_containers').closest('[role="tabpanel"]');
      return !!panel && panel.contains(document.getElementById('sf-root'));
    });
    ok(inPanel, 'the folders table should be inside the Docker Containers panel');
    const shown = () => page.$eval('#sf-root', (n) => n.getClientRects().length > 0);
    ok(await shown(), 'the folders table should show under Docker Containers');
    await page.click('#tab2');
    ok(!(await shown()), 'the folders table should not show under Compose');
    await shot('24-tabbed-compose');
    await page.click('#tab1');
    ok(await shown(), 'the folders table should show again under Docker Containers');
  }),

  t('the status shows uptime, health and how a container last exited', async () => {
    await fresh();
    const row = (n) => `.sf-row-ct[data-container="${n}"]`;
    const sub = (n) => text(`${row(n)} .sf-sub`);
    const warn = (n) => page.$eval(`${row(n)} .sf-sub`, (x) => x.classList.contains('sf-sub-warn'));

    ok(await sub('plex') === 'up 3 days · healthy', `plex: ${await sub('plex')}`);
    ok(await sub('qbittorrent') === 'up 3 days', `qbittorrent: ${await sub('qbittorrent')}`);
    ok(await sub('radarr') === 'health check pending', `radarr: ${await sub('radarr')}`);
    ok(await sub('zigbee2mqtt') === 'up 3 days', `a paused container: ${await sub('zigbee2mqtt')}`);
    ok(!(await warn('plex')), 'a healthy container should not be flagged');

    /* An error exit is flagged; restarting and unhealthy are states of their own. */
    ok(await sub('prowlarr') === 'exit 137 · 6 hours ago', `prowlarr: ${await sub('prowlarr')}`);
    ok(await warn('prowlarr'), 'exit 137 should be flagged');
    ok(await text(`${row('immich')} .sf-status-text`) === 'Restarting', 'immich should read Restarting');
    ok(await sub('immich') === 'exit 1 · 8 seconds ago', `immich: ${await sub('immich')}`);
    ok(await text(`${row('open-webui')} .sf-status-text`) === 'Unhealthy', 'open-webui should read Unhealthy');
    ok(await count(`${row('open-webui')} .sf-dot-unhealthy`) === 1, 'unhealthy needs its own marker');
    ok(await text('.sf-row-folder[data-folder="f-ai"] .sf-folder-alert') === '1 unhealthy',
       'the AI folder should say one member is unhealthy');
    ok(await count('.sf-row-folder[data-folder="f-media"] .sf-folder-alert') === 0,
       'a folder with nothing wrong should say nothing extra');
    await shot('25-status-details');

    /* A stop from the page is a normal exit: grey, no code. */
    await openContainer('qbittorrent');
    await page.evaluate(() => [...document.querySelectorAll('.sf-ctm-act')].find((b) => b.textContent.trim() === 'Stop').click());
    await page.waitForFunction(() => {
      const s = document.querySelector('.sf-row-ct[data-container="qbittorrent"] .sf-sub');
      return s && s.textContent.trim() === '2 seconds ago';
    }, { timeout: 8000 });
    ok(!(await warn('qbittorrent')), 'a normal stop should not be flagged');
  }),

  t('Compose containers show their stack, and images their version', async () => {
    await fresh();
    const row = (n) => `.sf-row-ct[data-container="${n}"]`;
    ok(await text(`${row('nextcloud')} .sf-stack`) === 'cloud', 'nextcloud should show its Compose stack');
    ok(await page.$eval(`${row('nextcloud')} .sf-stack`, (n) => n.title) === 'Compose stack: cloud', 'the chip should name the stack');
    ok(await count(`${row('plex')} .sf-stack`) === 0, 'a template container has no stack');

    ok(await text(`${row('sonarr')} .sf-version`) === '4.0.10.2544-ls259', 'sonarr should show its version');
    ok(await text(`${row('sonarr')} .sf-badge`) === 'Update ready', 'the update state stays under the version');
    ok(await count(`${row('ollama')} .sf-version`) === 0, 'an image without a version label shows none');
  }),

  t('the Network column shows each container\'s network and address', async () => {
    await fresh();
    const heads = await page.$$eval('.sf-row-head .sf-cell', (n) => n.map((x) => x.textContent.trim()));
    const at = heads.indexOf('Network');
    ok(at === heads.indexOf('Schedule') + 1, `Network should follow Schedule: ${JSON.stringify(heads)}`);

    const cell = (n) => page.$eval(`.sf-row-ct[data-container="${n}"]`, (r, i) => {
      const c = r.children[i];
      return [c.querySelector('.sf-net-name'), c.querySelector('.sf-net-ip')].map((x) => x ? x.textContent.trim() : '').join(' / ');
    }, at);
    ok(await cell('plex') === 'host / 10.0.0.10', `plex: ${await cell('plex')}`);
    ok(await cell('nextcloud') === 'cloud_default / 172.20.0.3', `nextcloud: ${await cell('nextcloud')}`);
    ok(await cell('nginx-proxy-manager') === 'br0 / 10.0.0.50', `nginx-proxy-manager: ${await cell('nginx-proxy-manager')}`);
    ok(await cell('redis') === 'via nextcloud / shares its network', `redis: ${await cell('redis')}`);
    ok(await cell('prowlarr') === 'bridge / not running', `prowlarr: ${await cell('prowlarr')}`);
  }),

  t('autostart shows the delay before the next container starts', async () => {
    await fresh();
    const label = (n) => text(`.sf-row-ct[data-container="${n}"] .sf-switch-label`);
    ok(await label('mariadb') === 'On · 15 s', `mariadb: ${await label('mariadb')}`);
    ok(await label('redis') === 'On', `redis: ${await label('redis')}`);
    ok(await label('immich') === 'Off', `immich: ${await label('immich')}`);
  }),

  /* ---------------------------------------------------------------------
   * Schedules (fixtures/schedules.json): plex restarts Mon and Thu at 04:00
   * and updates itself daily at 03:00, radarr updates at 03:00 and sonarr
   * at 04:00, homeassistant restarts daily at 05:30, ollama is off from
   * 01:00 to 07:00. The AI folder restarts on Sundays at 04:30; ollama is
   * switched off there, so only open-webui follows it.
   * ------------------------------------------------------------------- */
  t('the Schedule column shows each container\'s schedule, and folders count them', async () => {
    await fresh();
    const col = (await page.$$eval('.sf-row-head .sf-cell', (n) => n.map((x) => x.textContent.trim()))).indexOf('Schedule');
    ok(col === 4, `Schedule should follow Version, at cell ${col}`);
    const cell = (sel) => page.$eval(sel, (r, i) => [...r.children[i].querySelectorAll('.sf-sched-chip')].map((c) => c.textContent.trim()).join('|') || r.children[i].textContent.trim(), col);

    const want = {
      plex: 'Mon, Thu 04:00|Update daily 03:00',
      homeassistant: 'Daily 05:30',
      ollama: 'Off 01:00–07:00',
      sonarr: 'Update daily 04:00',
      'open-webui': 'Sun 04:30',
      qbittorrent: '—'
    };
    for (const [name, chips] of Object.entries(want)) {
      const got = await cell(`.sf-row-ct[data-container="${name}"]`);
      ok(got === chips, `${name}: "${got}", wanted "${chips}"`);
    }
    const from = await page.$eval('.sf-row-ct[data-container="open-webui"] .sf-sched-chip', (c) => c.title);
    ok(from === 'AI\'s schedule: restarts', `open-webui's chip should say it is the folder's: "${from}"`);
    for (const [id, n] of [['f-media', '3 scheduled'], ['f-home', '1 scheduled'], ['f-ai', 'Sun 04:30']]) {
      const got = await cell(`.sf-row-folder[data-folder="${id}"]`);
      ok(got === n, `${id}: "${got}"`);
    }
    const widths = await page.$$eval('.sf-row-head, .sf-row-folder, .sf-row-ct', (rows) => [...new Set(rows.map((r) => r.children.length))]);
    ok(widths.length === 1, `every row should have as many cells as the header: ${JSON.stringify(widths)}`);
    await shot('29-schedule-column');
  }),

  t('Schedule… opens from the row icon, its ⋮ and a folded strip icon', async () => {
    const schedule = async () => {
      await page.waitForSelector('.sf-ctm', { timeout: 3000 });
      const row = await page.evaluate(() => {
        const b = [...document.querySelectorAll('.sf-ctm-list .sf-menu-item')].find((n) => n.querySelector('.sf-menu-label').textContent === 'Schedule…');
        return b ? (b.querySelector('.sf-menu-hint') || {}).textContent || '' : null;
      });
      ok(row === 'Mon, Thu 04:00', `Schedule… should be there with plex's restart beside it, got ${JSON.stringify(row)}`);
      await clickButton('.sf-ctm-list', 'Schedule…Mon, Thu 04:00');
      await page.waitForSelector('.sf-dialog .sf-sch', { timeout: 3000 });
      ok(await text('.sf-dialog-title') === 'plex', 'the dialog is for plex');
      ok(await count('.sf-ctm') === 0, 'the popover closes first');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
    };

    await fresh();
    await page.click('.sf-row-ct[data-container="plex"] .sf-ct-icon');
    await schedule();
    ok(await page.evaluate(() => document.activeElement.classList.contains('sf-ct-icon')), 'Escape should hand focus back to the row icon');

    await page.click('.sf-row-ct[data-container="plex"] .sf-kebab');
    await schedule();

    await fresh('&folded=all');
    await page.click('.sf-row-folder[data-folder="f-media"] .sf-strip-btn');
    await schedule();
  }),

  t('the schedule dialog saves restart, off hours and auto-update', async () => {
    await fresh();
    await page.click('.sf-row-ct[data-container="qbittorrent"] .sf-kebab');
    await page.waitForSelector('.sf-ctm', { timeout: 3000 });
    await clickButton('.sf-ctm-list', 'Schedule…');
    await page.waitForSelector('.sf-dialog .sf-sch', { timeout: 3000 });

    const switches = () => page.$$eval('.sf-sch .sf-switch', (n) => n.map((s) => s.getAttribute('aria-pressed')));
    ok(JSON.stringify(await switches()) === '["false","false","false"]', 'nothing is on for qbittorrent');
    ok(await count('.sf-sch-sub:not([hidden])') === 0, 'what each part needs stays hidden while it is off');
    ok(await page.evaluate(() => document.activeElement.getAttribute('aria-label')) === 'Restart on a schedule', 'focus starts on the first switch');

    await page.click('[aria-label="Restart on a schedule"]');
    const pressed = (group) => page.$$eval(`[aria-label="${group}"] .sf-sch-day[aria-pressed="true"]`, (n) => n.map((b) => b.textContent).join());
    ok(await pressed('Restart days') === 'Su', `a new restart starts on Sunday: ${await pressed('Restart days')}`);
    await page.click('[aria-label="Restart days"] [aria-label="Monday"]');
    await page.click('[aria-label="Restart days"] [aria-label="Wednesday"]');
    await setTime('Restart', 'Time', '02:30');

    await page.click('[aria-label="Turn off for some hours"]');
    await setTime('Off hours', 'Stop at', '00:30');
    await setTime('Off hours', 'Start at', '06:00');

    await page.click('[aria-label="Update automatically"]');
    ok(await pressed('Update days') === 'Mo,Tu,We,Th,Fr,Sa,Su', `a new auto-update starts on every day: ${await pressed('Update days')}`);
    const summary = () => text('.sf-sch-sum');
    ok(await summary() === 'Checks every day at 03:00, and installs a new version when there is one.', `summary: ${await summary()}`);
    await page.click('[aria-label="Update days"] [aria-label="Saturday"]');
    await page.click('[aria-label="Update days"] [aria-label="Sunday"]');
    await setTime('Auto-update', 'Time', '05:15');
    ok(await summary() === 'Checks Monday to Friday at 05:15, and installs a new version when there is one.', `summary: ${await summary()}`);
    ok(await count('.sf-dialog input[type="time"]') === 4, 'on a desktop the times are the browser\'s own fields');
    ok(await count('.sf-dialog-sheet .sf-tw-row') === 0, 'and no wheel');
    await settle();
    await shot('30-schedule-dialog');

    await clickButton('.sf-dialog-foot', 'Save');
    await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });

    const chips = await page.$$eval('.sf-row-ct[data-container="qbittorrent"] .sf-sched-chip', (n) => n.map((c) => c.textContent));
    ok(JSON.stringify(chips) === '["Mon, Wed, Sun 02:30","Off 00:30–06:00","Update Mon–Fri 05:15"]', `chips were ${JSON.stringify(chips)}`);
    ok(await page.$eval('.sf-row-folder[data-folder="f-media"]', (r) => r.textContent.includes('4 scheduled')), 'Media should count it');

    const data = await page.evaluate(() => fetch('/plugins/simple.folders/include/Data.php').then((r) => r.json()));
    ok(JSON.stringify(data.schedules.qbittorrent) === JSON.stringify({
      restart: { days: [1, 3, 7], time: '02:30' }, off: { stop: '00:30', start: '06:00' }, update: { days: [1, 2, 3, 4, 5], time: '05:15' }
    }), `stored as ${JSON.stringify(data.schedules.qbittorrent)}`);

    const cron = readFileSync(join(HERE, '../state/config/schedules.cron'), 'utf8');
    for (const line of [
      `30 2 * * 0,1,3 ${SCRIPT} 'restart' 'qbittorrent' > /dev/null 2>&1`,
      `30 0 * * * ${SCRIPT} 'stop' 'qbittorrent' > /dev/null 2>&1`,
      `0 6 * * * ${SCRIPT} 'start' 'qbittorrent' > /dev/null 2>&1`,
      `0 3 * * * ${SCRIPT} 'update' '03:00' > /dev/null 2>&1`,
      `15 5 * * 1,2,3,4,5 ${SCRIPT} 'update' '05:15' > /dev/null 2>&1`
    ]) ok(cron.split('\n').includes(line), `cron should have: ${line}\n${cron}`);
    ok(cron.split('\n').filter((l) => l.includes("'update' '03:00'")).length === 1, 'one line runs every auto-update at 03:00');
  }),

  t('an auto-update with no day picked is no auto-update', async () => {
    await fresh();
    await openContainer('sonarr');
    await clickButton('.sf-ctm-list', 'Schedule…Update daily 04:00');
    await page.waitForSelector('.sf-dialog .sf-sch', { timeout: 3000 });
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) {
      await page.click(`[aria-label="Update days"] [aria-label="${day}"]`);
    }
    ok(await text('.sf-sch-sum') === 'Pick at least one day.', `summary: ${await text('.sf-sch-sum')}`);
    await clickButton('.sf-dialog-foot', 'Save');
    await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
    const data = await page.evaluate(() => fetch('/plugins/simple.folders/include/Data.php').then((r) => r.json()));
    ok(!('sonarr' in data.schedules), `sonarr should have nothing left: ${JSON.stringify(data.schedules.sonarr)}`);
  }),

  t('Cancel keeps a schedule, a bad one is refused, and an empty one removes it', async () => {
    await fresh();
    const open = async () => {
      await page.click('.sf-row-ct[data-container="plex"] .sf-kebab');
      await page.waitForSelector('.sf-ctm', { timeout: 3000 });
      await clickButton('.sf-ctm-list', 'Schedule…Mon, Thu 04:00');
      await page.waitForSelector('.sf-dialog .sf-sch', { timeout: 3000 });
    };
    const chips = () => page.$$eval('.sf-row-ct[data-container="plex"] .sf-sched-chip', (n) => n.map((c) => c.textContent).join('|'));

    await open();
    await page.click('[aria-label="Update automatically"]');
    await clickButton('.sf-dialog-foot', 'Cancel');
    await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
    ok(await chips() === 'Mon, Thu 04:00|Update daily 03:00', `Cancel changed the schedule: ${await chips()}`);

    await open();
    await page.click('[aria-label="Turn off for some hours"]');
    await page.evaluate(() => {
      for (const input of document.querySelectorAll('.sf-sch-pair input')) {
        input.value = '05:00';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await clickButton('.sf-dialog-foot', 'Save');
    await page.waitForFunction(() => /different start time/.test((document.querySelector('.sf-sch-error') || {}).textContent || ''), { timeout: 3000 });
    ok(await count('.sf-dialog') === 1, 'the dialog stays open to be fixed');

    await page.click('[aria-label="Turn off for some hours"]');
    await page.click('[aria-label="Restart on a schedule"]');
    await page.click('[aria-label="Update automatically"]');
    await clickButton('.sf-dialog-foot', 'Save');
    await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
    ok(await page.$eval('.sf-row-ct[data-container="plex"]', (r) => !r.querySelector('.sf-sched-chip')), 'plex should have no schedule left');
    const data = await page.evaluate(() => fetch('/plugins/simple.folders/include/Data.php').then((r) => r.json()));
    ok(!('plex' in data.schedules), 'plex should be gone from the stored schedules');
    ok(await page.$eval('.sf-row-folder[data-folder="f-media"]', (r) => r.textContent.includes('2 scheduled')), 'Media should count one fewer');
  }),

  t('the schedule dialog follows Unraid\'s light themes', async () => {
    await fresh('&theme=white');
    await page.click('.sf-row-ct[data-container="plex"] .sf-kebab');
    await page.waitForSelector('.sf-ctm', { timeout: 3000 });
    await clickButton('.sf-ctm-list', 'Schedule…Mon, Thu 04:00');
    await page.waitForSelector('.sf-dialog .sf-sch', { timeout: 3000 });
    const look = await page.evaluate(() => ({
      dialog: getComputedStyle(document.querySelector('.sf-dialog')).backgroundColor,
      day: getComputedStyle(document.querySelector('.sf-sch-day[aria-pressed="true"]')).backgroundColor,
      text: getComputedStyle(document.querySelector('.sf-sch-title')).color
    }));
    ok(look.dialog === 'rgb(255, 255, 255)', `the dialog should be white: ${look.dialog}`);
    ok(look.day !== look.dialog && look.text !== look.dialog, `the light accent and text should show: ${JSON.stringify(look)}`);
    await settle();
    await shot('31-schedule-light');
  }),

  t('a folder\'s Schedule… lists its members, each following it or keeping its own', async () => {
    await fresh();
    await page.click('.sf-row-folder[data-folder="f-ai"] .sf-folder-icon');
    await page.waitForSelector('.sf-fm', { timeout: 3000 });
    const hint = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.sf-fm .sf-menu-item')].find((n) => n.querySelector('.sf-menu-label').textContent === 'Schedule…');
      return b ? (b.querySelector('.sf-menu-hint') || {}).textContent || '' : null;
    });
    ok(hint === 'Sun 04:30', `Schedule… should show the folder's restart: ${JSON.stringify(hint)}`);
    await clickFolderControl('Schedule…');
    await page.waitForSelector('.sf-dialog .sf-sch-mem', { timeout: 3000 });
    ok(await text('.sf-dialog-title') === 'AI', 'the dialog is for the folder');
    ok(await text('.sf-dialog .sf-sch-state') === 'Folder · 2 containers', `sub: ${await text('.sf-dialog .sf-sch-state')}`);
    const descs = await page.$$eval('.sf-sch-desc', (n) => n.map((d) => d.textContent));
    ok(JSON.stringify(descs) === JSON.stringify(['The whole folder, in its start order', 'Stopped last to first, started first to last', 'Each container with a new version']),
       `descriptions: ${JSON.stringify(descs)}`);

    const members = () => page.$$eval('.sf-sch-mem-row', (rows) => rows.map((r) => [
      r.querySelector('.sf-sch-mem-num').textContent, r.querySelector('.sf-sch-mem-name').textContent,
      r.querySelector('.sf-switch').getAttribute('aria-pressed'), r.querySelector('.sf-sch-mem-desc').textContent].join('|')));
    ok(await text('.sf-sch-mem-title') === '1 of 2 containers follow it', `head: ${await text('.sf-sch-mem-title')}`);
    ok(JSON.stringify(await members()) === JSON.stringify(['1|ollama|false|Own schedule: Off 01:00–07:00', '2|open-webui|true|Folder schedule']),
       `members: ${JSON.stringify(await members())}`);

    await page.click('[aria-label="ollama follows the folder"]');
    ok(await text('.sf-sch-mem-title') === 'All 2 containers follow it', `head: ${await text('.sf-sch-mem-title')}`);
    ok((await members())[0] === '1|ollama|true|Folder schedule; its own is set aside', `ollama: ${(await members())[0]}`);
    await page.click('[aria-label="Update automatically"]');
    await settle();
    await shot('32-folder-schedule');
    await clickButton('.sf-dialog-foot', 'Save');
    await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });

    const chips = (sel) => page.$$eval(`${sel} .sf-sched-chip`, (n) => n.map((c) => c.textContent).join('|'));
    ok(await chips('.sf-row-folder[data-folder="f-ai"]') === 'Sun 04:30|Update daily 03:00', `AI: ${await chips('.sf-row-folder[data-folder="f-ai"]')}`);
    ok(await chips('.sf-row-ct[data-container="ollama"]') === 'Sun 04:30|Update daily 03:00', `ollama follows it now: ${await chips('.sf-row-ct[data-container="ollama"]')}`);
    const data = await page.evaluate(() => fetch('/plugins/simple.folders/include/Data.php').then((r) => r.json()));
    ok(JSON.stringify(data.folderSchedules['f-ai']) === JSON.stringify({
      restart: { days: [7], time: '04:30' }, update: { days: [1, 2, 3, 4, 5, 6, 7], time: '03:00' }, skip: []
    }), `stored as ${JSON.stringify(data.folderSchedules['f-ai'])}`);
    ok(JSON.stringify(data.schedules.ollama) === JSON.stringify({ off: { stop: '01:00', start: '07:00' } }), 'ollama\'s own is kept');
    const cron = readFileSync(join(HERE, '../state/config/schedules.cron'), 'utf8');
    ok(cron.split('\n').includes(`30 4 * * 0 ${SCRIPT} 'folder-restart' 'f-ai' > /dev/null 2>&1`), `cron:\n${cron}`);

    /* ollama's own dialog says why its own does not run. */
    await openContainer('ollama');
    await clickButton('.sf-ctm-list', 'Schedule…Sun 04:30');
    await page.waitForSelector('.sf-dialog .sf-sch', { timeout: 3000 });
    ok(await text('.sf-sch-note-title') === 'Follows the AI folder’s schedule', `note: ${await text('.sf-sch-note-title')}`);
    ok(await page.$eval('[aria-label="Turn off for some hours"]', (b) => b.getAttribute('aria-pressed')) === 'true', 'its own off hours are still there');
  }),

  t('a folder\'s schedule switched off gives its members their own back', async () => {
    await fresh();
    await page.click('.sf-row-folder[data-folder="f-ai"] .sf-kebab');
    await page.waitForSelector('.sf-fm', { timeout: 3000 });
    await clickFolderControl('Schedule…');
    await page.waitForSelector('.sf-dialog .sf-sch-mem', { timeout: 3000 });
    await page.click('[aria-label="Restart on a schedule"]');
    const subs = await page.$$eval('.sf-sch-mem-desc', (n) => n.map((d) => d.textContent));
    ok(JSON.stringify(subs) === JSON.stringify(['Own schedule: Off 01:00–07:00', 'No schedule']), `with nothing on: ${JSON.stringify(subs)}`);
    await clickButton('.sf-dialog-foot', 'Save');
    await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
    const cell = (sel) => page.$eval(sel, (r) => r.querySelector('.sf-cell-name') && [...r.querySelectorAll('.sf-sched-chip')].map((c) => c.textContent).join('|'));
    ok(await cell('.sf-row-ct[data-container="open-webui"]') === '', 'open-webui has no schedule now');
    ok(await page.$eval('.sf-row-folder[data-folder="f-ai"]', (r) => r.textContent.includes('1 scheduled')), 'AI counts ollama\'s own');
    const data = await page.evaluate(() => fetch('/plugins/simple.folders/include/Data.php').then((r) => r.json()));
    ok(!('f-ai' in data.folderSchedules), 'the folder\'s schedule is gone');
    ok(!readFileSync(join(HERE, '../state/config/schedules.cron'), 'utf8').includes('folder-restart'), 'and its cron line');
  }),

  t('deleting a folder deletes its schedule', async () => {
    await fresh();
    const status = await page.evaluate(() => {
      const body = new URLSearchParams({ action: 'delete', id: 'f-ai', csrf_token: '0123456789ABCDEF' });
      return fetch('/plugins/simple.folders/include/Folders.php', { method: 'POST', body }).then((r) => r.status);
    });
    ok(status === 200, `delete answered ${status}`);
    const data = await page.evaluate(() => fetch('/plugins/simple.folders/include/Data.php').then((r) => r.json()));
    ok(!('f-ai' in data.folderSchedules), `still there: ${JSON.stringify(data.folderSchedules)}`);
  }),

  t('on a phone a schedule rises from the bottom, and its times turn on a wheel', async () => {
    /* Before loading: a change to isMobile reloads the page. */
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await fresh();
    try {
      await openContainer('plex');
      await clickButton('.sf-ctm-list', 'Schedule…Mon, Thu 04:00');
      await page.waitForSelector('.sf-dialog-sheet .sf-sch', { timeout: 3000 });
      await settle();
      const box = await page.$eval('.sf-dialog-sheet', (d) => { const r = d.getBoundingClientRect(); return [r.left, r.top, r.width, r.bottom].map(Math.round); });
      ok(JSON.stringify(box) === '[0,60,390,844]', `the sheet should fill the width from 60px down: ${JSON.stringify(box)}`);
      ok(await page.$eval('.sf-sheet-grab', (g) => getComputedStyle(g).display) === 'block', 'with a handle');
      ok(await count('.sf-dialog input[type="time"]') === 0, 'no browser time fields');

      const rows = () => page.$$eval('.sf-tw-row', (n) => n.filter((r) => r.offsetParent).map((r) => r.textContent));
      ok(JSON.stringify(await rows()) === '["Time04:00","Time03:00"]', `time rows: ${JSON.stringify(await rows())}`);
      const wheel = (i) => page.$$eval('.sf-tw-wheel:not([hidden]) .sf-tw-col', (cols, k) => [...cols[k].querySelectorAll('.sf-tw-i')].map((x) => x.textContent).join(' '), i);
      const value = () => page.$eval('.sf-tw-row.is-open .sf-tw-value', (v) => v.textContent);

      await page.click('[aria-label="Restart days"] ~ .sf-tw-group .sf-tw-row');
      ok(await page.$eval('.sf-tw-row.is-open', (r) => r.getAttribute('aria-expanded')) === 'true', 'the row opens its wheel');
      ok(await wheel(0) === '02 03 04 05 06' && await wheel(1) === '50 55 00 05 10', `wheels: ${await wheel(0)} / ${await wheel(1)}`);
      const sizes = await page.evaluate(() => [
        getComputedStyle(document.querySelector('.sf-tw-row.is-open .sf-tw-value')).fontSize,
        getComputedStyle(document.querySelector('.sf-tw-wheel:not([hidden]) .sf-tw-i.is-cur')).fontSize,
        getComputedStyle(document.querySelector('.sf-tw-wheel:not([hidden]) .sf-tw-i.is-near')).fontSize,
        getComputedStyle(document.querySelector('.sf-sch-title')).fontSize].join());
      ok(sizes === '14px,15px,14px,14px', `the wheel sits at the dialog's text size: ${sizes}`);

      /* A tap on a number picks it. */
      const item = async (col, o) => (await page.$$('.sf-tw-wheel:not([hidden]) .sf-tw-col'))[col].$(`.sf-tw-i[data-o="${o}"]`);
      await (await item(0, 2)).click();
      ok(await value() === '06:00', `a tap on 06: ${await value()}`);

      /* A finger dragging the minutes up two rows turns them two steps on. */
      const m = await (await item(1, 0)).boundingBox();
      await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2);
      await page.mouse.down();
      await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2 - 74, { steps: 8 });
      await page.mouse.up();
      ok(await value() === '06:10', `a drag up two rows: ${await value()}`);

      /* The arrow keys and the mouse wheel too. */
      await page.focus('.sf-tw-wheel:not([hidden]) .sf-tw-col[aria-label="Hour"]');
      await page.keyboard.press('ArrowDown');
      ok(await value() === '05:10', `ArrowDown on the hours: ${await value()}`);
      const mm = await (await item(1, 0)).boundingBox();
      await page.mouse.move(mm.x + 5, mm.y + 5);
      await page.mouse.wheel({ deltaY: 36 });
      await page.waitForFunction(() => document.querySelector('.sf-tw-row.is-open .sf-tw-value').textContent === '05:15', { timeout: 2000 })
        .catch(() => {});
      ok(await value() === '05:15', `the mouse wheel: ${await value()}`);
      ok(await page.$eval('.sf-tw-wheel:not([hidden]) .sf-tw-col[aria-label="Minutes"]', (c) => c.getAttribute('aria-valuetext')) === '15', 'the wheel tells assistive tech its value');
      await settle();
      await shot('33-schedule-phone-wheel');

      /* One wheel at a time. */
      await page.click('[aria-label="Update days"] ~ .sf-tw-group .sf-tw-row');
      ok(await count('.sf-tw-wheel:not([hidden])') === 1 && await value() === '03:00', 'opening another closes the first');

      await clickButton('.sf-dialog-foot', 'Save');
      await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
      const data = await page.evaluate(() => fetch('/plugins/simple.folders/include/Data.php').then((r) => r.json()));
      ok(data.schedules.plex.restart.time === '05:15', `stored ${JSON.stringify(data.schedules.plex)}`);

      /* A swipe down on the header closes it, saving nothing. */
      await openContainer('plex');
      await clickButton('.sf-ctm-list', 'Schedule…Mon, Thu 05:15');
      await page.waitForSelector('.sf-dialog-sheet .sf-sch', { timeout: 3000 });
      await settle();
      await page.click('[aria-label="Update automatically"]');
      const h = await page.$eval('.sf-dialog-title', (t) => { const r = t.getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; });
      await page.mouse.move(h.x, h.y);
      await page.mouse.down();
      await page.mouse.move(h.x, h.y + 400, { steps: 10 });
      await page.mouse.up();
      await page.waitForFunction(() => !document.querySelector('.sf-dialog'), { timeout: 3000 });
      const after = await page.evaluate(() => fetch('/plugins/simple.folders/include/Data.php').then((r) => r.json()));
      ok(!!after.schedules.plex.update, 'nothing was saved');
    } finally {
      await page.setViewport({ width: 1440, height: 1000 });
    }
  }),

  t('the container popover keeps its details folded until asked', async () => {
    await fresh();
    await openContainer('sonarr');
    const state = () => page.$eval('.sf-ctm-details', (d) => ({
      expanded: d.querySelector('.sf-ctm-disc').getAttribute('aria-expanded'),
      hidden: d.querySelector('.sf-ctm-body').hidden,
      text: d.querySelector('.sf-ctm-body').textContent
    }));
    let s = await state();
    ok(s.expanded === 'false' && s.hidden, 'details should start folded');

    await page.click('.sf-ctm-disc');
    s = await state();
    ok(s.expanded === 'true' && !s.hidden, 'one click should open the details');
    for (const want of ['bridge', '172.17.0.5', '02:42:ac:11:00:05', '2026', '/tv', '→ /mnt/user/media/tv',
                        '→ /mnt/user/downloads (read-only)']) {
      ok(s.text.includes(want), `details should include "${want}": ${s.text}`);
    }
    await settle();
    await shot('26-popover-details');
  }),

  t('the container popover links to the template\'s Project page and Support', async () => {
    await fresh();
    const links = () => page.$$eval('.sf-ctm-list a.sf-menu-item', (n) => n.map((a) => ({
      label: a.querySelector('.sf-menu-label').textContent,
      site: a.querySelector('.sf-ctm-site') ? a.querySelector('.sf-ctm-site').textContent : '',
      href: a.getAttribute('href'), target: a.target, rel: a.rel
    })));
    const close = async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.sf-ctm'), { timeout: 3000 });
    };

    await openContainer('sonarr');
    let got = await links();
    ok(JSON.stringify(got.map((l) => [l.label, l.site, l.href])) === JSON.stringify([
      ['Project page', 'sonarr.tv', 'https://sonarr.tv/'],
      ['Support', 'github.com', 'https://github.com/linuxserver/docker-sonarr/issues']
    ]), `sonarr: ${JSON.stringify(got)}`);
    ok(got.every((l) => l.target === '_blank' && l.rel === 'noopener noreferrer'), 'links open a new tab and send no referrer');
    ok(await count('.sf-ctm-list .sf-menu-divider') === 1, 'a rule sets the links apart');

    /* Unraid styles bare links; these keep the row's colour, undecorated. */
    const look = await page.$eval('.sf-ctm-list a.sf-menu-item', (a) => [getComputedStyle(a).textDecorationLine, getComputedStyle(a).color]);
    const rowColour = await page.$eval('.sf-ctm-list button.sf-menu-item', (b) => getComputedStyle(b).color);
    ok(look[0] === 'none' && look[1] === rowColour, `link rows should look like the other rows: ${JSON.stringify(look)} vs ${rowColour}`);
    await settle();
    await shot('28-popover-links');

    /* The arrows reach them past Edit container… and Schedule…, and
     * choosing one closes the popover (the new tab itself is held back). */
    await page.evaluate(() => [...document.querySelectorAll('.sf-ctm-list .sf-menu-item')].find((n) => n.textContent.trim() === 'Edit container…').focus());
    const down = async () => {
      await page.keyboard.press('ArrowDown');
      return page.evaluate(() => (document.activeElement.querySelector('.sf-menu-label') || {}).textContent);
    };
    let label = await down();
    ok(label === 'Schedule…', `ArrowDown from Edit container… went to "${label}"`);
    label = await down();
    ok(label === 'Project page', `ArrowDown from Schedule… went to "${label}"`);
    await page.evaluate(() => document.addEventListener('click', (e) => e.preventDefault(), { capture: true, once: true }));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.sf-ctm'), { timeout: 3000 });

    const cases = [
      ['qbittorrent', [['Project page', 'qbittorrent.org']]],   // the template has Project only
      ['vaultwarden', [['Support', 'github.com']]],             // Support only
      ['nextcloud',   [['Project page', 'github.com']]],        // no template link: the image's label
      ['mariadb',     []],                                      // nothing to link to
      ['immich',      []]                                       // not an http(s) address
    ];
    for (const [name, want] of cases) {
      await openContainer(name);
      got = (await links()).map((l) => [l.label, l.site]);
      ok(JSON.stringify(got) === JSON.stringify(want), `${name}: ${JSON.stringify(got)}`);
      ok(await count('.sf-ctm-list .sf-menu-divider') === (want.length ? 1 : 0), `${name}: a rule only with links`);
      await close();
    }
  }),

  t('columns hide, move and reset, and the layout is kept on the server', async () => {
    await fresh();
    const heads = () => page.$$eval('.sf-row-head .sf-cell', (n) => n.map((x) => x.textContent.trim()).filter(Boolean));
    const saved = (want) => page.waitForFunction(async (w) => {
      const r = await fetch('/plugins/simple.folders/include/Data.php').then((x) => x.json());
      return JSON.stringify(r.columns) === w;
    }, { timeout: 5000, polling: 200 }, JSON.stringify(want));

    ok((await heads()).join('|') === 'Container|Status|Version|Schedule|Network|Container Port|LAN IP:Port|CPU|Memory|Autostart',
       `default columns were ${(await heads()).join('|')}`);

    await page.click('.sf-btn-cols');
    await page.waitForSelector('.sf-cols', { timeout: 3000 });
    ok(await page.$eval('.sf-btn-cols', (b) => b.getAttribute('aria-expanded')) === 'true', 'the button should say its list is open');

    await page.click('.sf-cols input[data-col="version"]');
    ok(!(await heads()).includes('Version'), 'unticking Version should hide it');
    const widths = await page.$$eval('.sf-row-head, .sf-row-folder, .sf-row-ct', (rows) => [...new Set(rows.map((r) => r.children.length))]);
    ok(widths.length === 1, `every row should have as many cells as the header: ${JSON.stringify(widths)}`);

    for (let i = 0; i < 5; i++) await page.click('.sf-cols [data-key="cpu"] [data-move="up"]');
    ok((await heads()).join('|') === 'Container|Status|CPU|Schedule|Network|Container Port|LAN IP:Port|Memory|Autostart',
       `after moving CPU: ${(await heads()).join('|')}`);
    const cpuAt = (await page.$$eval('.sf-row-head .sf-cell', (n) => n.map((x) => x.textContent.trim()))).indexOf('CPU');
    ok(await page.$eval('.sf-row-ct[data-container="plex"]', (r, i) => r.children[i].classList.contains('sf-cell-cpu'), cpuAt),
       'the CPU figures should move with their heading');
    await shot('27-columns');

    await saved({ order: ['status', 'cpu', 'version', 'schedule', 'network', 'cport', 'lan', 'memory', 'autostart'], hidden: ['version'] });
    await page.goto(`${BASE}/?nostream=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.sf-card', { timeout: 10000 });
    ok((await heads()).join('|') === 'Container|Status|CPU|Schedule|Network|Container Port|LAN IP:Port|Memory|Autostart',
       `after a reload: ${(await heads()).join('|')}`);

    await page.click('.sf-btn-cols');
    await page.waitForSelector('.sf-cols', { timeout: 3000 });
    await page.click('.sf-cols-reset');
    ok((await heads()).join('|') === 'Container|Status|Version|Schedule|Network|Container Port|LAN IP:Port|CPU|Memory|Autostart',
       `after Reset: ${(await heads()).join('|')}`);
    await saved({ order: ['status', 'version', 'schedule', 'network', 'cport', 'lan', 'cpu', 'memory', 'autostart'], hidden: [] });

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sf-cols'), { timeout: 3000 });
    ok(await page.evaluate(() => document.activeElement.classList.contains('sf-btn-cols')), 'Escape should return focus to Columns');
  }),

  t('the Columns list works from the keyboard', async () => {
    await fresh();
    const heads = () => page.$$eval('.sf-row-head .sf-cell', (n) => n.map((x) => x.textContent.trim()).filter(Boolean));
    const focused = () => page.evaluate(() => {
      const a = document.activeElement;
      return a.getAttribute('aria-label') || a.getAttribute('data-col') || a.textContent.trim();
    });

    await page.focus('.sf-btn-cols');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.sf-cols', { timeout: 3000 });
    ok(await focused() === 'status', `the list should open on its first tick box, got "${await focused()}"`);

    await page.keyboard.press('ArrowDown');
    ok(await focused() === 'version', `ArrowDown went to "${await focused()}"`);
    await page.keyboard.press('Space');
    ok(!(await heads()).includes('Version'), 'Space should untick Version');
    ok(await focused() === 'version', 'focus should stay on the tick box');

    await page.keyboard.press('ArrowRight');
    ok(await focused() === 'Move Version up', `ArrowRight went to "${await focused()}"`);
    await page.keyboard.press('Enter');
    /* Version is first now, so its up arrow is off; focus moves to down. */
    ok(await focused() === 'Move Version down', `after moving to the top, focus was "${await focused()}"`);
    ok((await page.$$eval('.sf-cols .sf-col-list .sf-col-row', (n) => n.map((r) => r.dataset.key)))[0] === 'version',
       'Version should be first in the list');

    await page.keyboard.press('Tab');
    ok(await focused() === 'Reset', `Tab went to "${await focused()}"`);
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => !document.querySelector('.sf-cols'), { timeout: 3000 });
    ok(await page.evaluate(() => document.activeElement.classList.contains('sf-btn-cols')), 'Tab past Reset should leave the list');
  }),

  t('a column drags to a new place in the Columns list', async () => {
    await fresh();
    await page.click('.sf-btn-cols');
    await page.waitForSelector('.sf-cols', { timeout: 3000 });

    const grip = await (await page.$('.sf-cols [data-key="autostart"] .sf-col-grip')).boundingBox();
    const top = await (await page.$('.sf-cols .sf-col-list .sf-col-row')).boundingBox();
    const x = grip.x + grip.width / 2;
    await page.mouse.move(x, grip.y + grip.height / 2);
    await page.mouse.down();
    for (let y = grip.y; y > top.y + 2; y -= 10) await page.mouse.move(x, y);
    await page.mouse.move(x, top.y + 2);
    await page.mouse.up();

    const heads = await page.$$eval('.sf-row-head .sf-cell', (n) => n.map((x) => x.textContent.trim()).filter(Boolean));
    ok(heads.slice(0, 3).join('|') === 'Container|Autostart|Status', `after the drag: ${heads.join('|')}`);
    ok(await count('.sf-cols') === 1, 'the list should stay open after a drag');
  })
];

/* ------------------------------------------------------------------ */
/* A control in the folder popover, by its visible label. */
async function clickFolderControl(label) {
  const clicked = await page.evaluate((want) => {
    const pop = document.querySelector('.sf-fm');
    if (!pop) return false;
    const btn = [...pop.querySelectorAll('button')].find((b) => {
      const l = b.querySelector('.sf-fm-act-label, .sf-menu-label, .sf-ctm-chip-name');
      return (l || b).textContent.trim() === want;
    });
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`folder popover control "${label}" not found or disabled`);
}

/* A container's popover, from its strip icon or its row icon. */
async function openContainer(name) {
  await page.evaluate((n) => document.querySelector(`[aria-label^="Actions for ${n},"]`).click(), name);
  await page.waitForSelector('.sf-ctm', { timeout: 3000 });
}

async function clickChip(label) {
  const clicked = await page.evaluate((want) => {
    const chip = [...document.querySelectorAll('.sf-ctm-chip')].find((b) => b.textContent.trim() === want);
    if (!chip || chip.disabled) return false;
    chip.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`chip "${label}" not found or disabled`);
}

/* Tick one checklist row at a time, re-querying between clicks. */
async function tickMembers(names) {
  for (const name of names) {
    const found = await page.evaluate((want) => {
      const row = [...document.querySelectorAll('.sf-ct-opt')]
        .find((r) => r.querySelector('.sf-ct-opt-name').textContent === want);
      if (!row) return false;
      row.querySelector('input').click();
      return true;
    }, name);
    if (!found) throw new Error(`container "${name}" not in the checklist`);
  }
}

/* Drive a real pointer drag from one element's grip to a point on another
 * row. CDP's mouse API dispatches genuine pointer events, so this exercises
 * the same path a person does - not a synthetic shortcut. */
async function dragGrip(fromSelector, toSelector, where = 'middle', handle = '.sf-grip') {
  const grip = await page.$(`${fromSelector} ${handle}`.trim());
  if (!grip) throw new Error(`no ${handle} on ${fromSelector}`);
  const g = await grip.boundingBox();

  const target = await page.$(toSelector);
  if (!target) throw new Error(`no drop target ${toSelector}`);
  const t = await target.boundingBox();
  const y = where === 'top' ? t.y + 2 : where === 'bottom' ? t.y + t.height - 2 : t.y + t.height / 2;

  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  /* Several steps: one jump would skip the movement threshold. */
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 10, { steps: 4 });
  await page.mouse.move(t.x + 120, y, { steps: 12 });
  await page.mouse.up();
}

const foldersNow = () => page.evaluate(async () => {
  const d = await (await fetch('/plugins/simple.folders/include/Data.php')).json();
  return d.folders.map((f) => ({ id: f.id, name: f.name, members: f.resolved }));
});

async function clickButton(scope, label) {
  const clicked = await page.evaluate((s, want) => {
    const btn = [...document.querySelectorAll(`${s} button`)]
      .find((b) => b.textContent.trim() === want);
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  }, scope, label);
  if (!clicked) throw new Error(`button "${label}" not found or disabled in ${scope}`);
}

/* ------------------------------------------------------------------ */
browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: { width: 1440, height: 1000 } });
page = await browser.newPage();

page.on('pageerror', (err) => results.push({ name: 'PAGE ERROR', error: err.message }));
page.on('console', (msg) => {
  if (msg.type() === 'error') results.push({ name: 'CONSOLE ERROR', error: msg.text() });
});

for (const test of TESTS) {
  if (ONLY && !test.name.includes(ONLY)) continue;
  try {
    await test.fn();
    results.push({ name: test.name, pass: true });
    console.log(`  ok   ${test.name}`);
  } catch (err) {
    results.push({ name: test.name, pass: false, error: err.message });
    console.log(`  FAIL ${test.name}\n       ${err.message}`);
    try { await shot(`fail-${test.name.slice(0, 40).replace(/\W+/g, '-')}`); } catch (e) {}
  }
}

await page.close();
await browser.disconnect();

const failed = results.filter((r) => r.pass === false || r.error);
writeFileSync(join(SHOTS, 'results.json'), JSON.stringify(results, null, 2));

console.log(`\n${results.filter((r) => r.pass).length} passed, ${failed.length} failed`);
if (failed.length) {
  for (const f of failed) console.log(`  - ${f.name}: ${f.error}`);
  process.exit(1);
}
