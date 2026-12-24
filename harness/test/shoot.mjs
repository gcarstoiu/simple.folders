/* simple.folders - product screenshots for the README and the Community Apps
 * listing.
 *
 *   node harness/test/shoot.mjs
 *
 * Hides the harness' own chrome so the capture shows only the plugin, then
 * writes docs/screenshot-*.png. Needs the harness and a CDP Chrome running
 * (see run.sh).
 *
 * NOT part of the plugin package. Never shipped.
 */
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT  = join(dirname(fileURLToPath(import.meta.url)), '../../docs');
const BASE = process.env.HARNESS_URL || 'http://localhost:8089';
const CDP  = process.env.CDP_URL || 'http://localhost:9222';

/* Wide enough for every column without the table scrolling sideways
 * (--sf-table-min plus the page's padding). */
const WIDTH = 1770;

const browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: { width: WIDTH, height: 900 } });
const page = await browser.newPage();
await page.evaluateOnNewDocument(() => { try { localStorage.clear(); } catch (e) {} });

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(query) {
  await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });
  await page.setViewport({ width: WIDTH, height: 900 });
  await page.goto(`${BASE}/?nostream=1${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.sf-card');

  /* Strip the harness' own header so the shot is the plugin alone. */
  await page.evaluate(() => {
    document.querySelector('.harness-bar')?.remove();
    document.querySelector('.title')?.remove();
    document.body.style.background = '#101215';
  });

  /* Give the live columns plausible values: the real page fills these from
     the dockerload stream, which is off for a settled capture. */
  await page.evaluate(() => {
    const SF = window.SimpleFolders;
    SF.store.state.containers.forEach((ct) => {
      if (ct.state !== 'running') return;
      SF.store.state.live[ct.name] = { cpu: ct.cpu ?? 0, mem: ct.mem ?? 0 };
    });
    SF.store.emit();
  });
}

/* Bottom of the given element plus a margin small enough to stop short of
 * the actions bar under the table. */
const bottomOf = (selector) => page.evaluate((sel) =>
  Math.ceil(document.querySelector(sel).getBoundingClientRect().bottom) + 8, selector);

async function save(name, height) {
  await page.setViewport({ width: WIDTH, height });
  await pause(300);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  console.log(`  ${name}.png`);
}

/* Everything folded: the folders with their icon strips, then the
 * containers in no folder. */
await open('&folded=all');
await save('screenshot-folded', await bottomOf('.sf-card'));

/* Everything unfolded. */
await open('');
await save('screenshot-expanded', await bottomOf('.sf-card'));

/* The Columns list, over the folded table. */
await open('&folded=all');
await page.setViewport({ width: WIDTH, height: await bottomOf('.sf-card') });
await page.click('.sf-btn-cols');
await page.waitForSelector('.sf-cols');
await save('screenshot-columns', Math.max(await bottomOf('.sf-card'), await bottomOf('.sf-cols')));

/* A container's menu with its Details unfolded: network, MAC, creation
 * date and volume mappings. Cut off under the menu. */
await open('');
await page.setViewport({ width: WIDTH, height: await bottomOf('.sf-card') });
await page.click('.sf-ct-icon[aria-label^="Actions for sonarr,"]');
await page.waitForSelector('.sf-ctm');
await page.click('.sf-ctm-disc');
await save('screenshot-details', (await bottomOf('.sf-ctm')) + 8);

/* plex's Schedule… dialog: a restart on two days and auto-update, over the
 * table with its Schedule column. */
await open('');
await page.setViewport({ width: WIDTH, height: await bottomOf('.sf-card') });
await page.click('.sf-ct-icon[aria-label^="Actions for plex,"]');
await page.waitForSelector('.sf-ctm');
await page.evaluate(() => [...document.querySelectorAll('.sf-ctm-list .sf-menu-item')]
  .find((b) => b.querySelector('.sf-menu-label').textContent === 'Schedule…').click());
await page.waitForSelector('.sf-dialog .sf-sch');
/* The dialog fades in; a shot taken during that shows the table through it. */
await page.waitForFunction(() => document.querySelector('.sf-dialog').getAnimations().every((a) => a.playState !== 'running'));
await pause(300);
/* Cropped to the dialog and the columns around it, from the table's header
 * down, so the dialog stays legible at the README's width. */
const clip = await page.evaluate(() => {
  const d = document.querySelector('.sf-dialog').getBoundingClientRect();
  const top = document.querySelector('.sf-row-head').getBoundingClientRect().top;
  return { x: Math.floor(d.left - 300), y: Math.floor(top), width: Math.ceil(d.width + 600), height: Math.ceil(d.bottom + 24 - top) };
});
await page.screenshot({ path: join(OUT, 'screenshot-schedule.png'), clip, captureBeyondViewport: false });
console.log('  screenshot-schedule.png');

/* The Compose tab, against the stand-in Compose Manager Plus: its stacks
 * in start order, paperless unfolded, then the Compose projects outside
 * it. Only the Compose section is kept. */
await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
await page.setViewport({ width: WIDTH, height: 900 });
await page.goto(`${BASE}/?nostream=1&cm=plus`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sfc-root .sf-card');
await page.evaluate(() => {
  document.querySelector('.harness-bar')?.remove();
  document.body.style.background = '#101215';
  const C = window.SimpleFolders.compose;
  C.store.state.containers.forEach((ct) => {
    if (ct.state === 'running') C.store.state.live[ct.name] = { cpu: ct.cpu ?? 0, mem: ct.mem ?? 0 };
  });
  C.store.state.expanded = { paperless: true };
  C.store.emit();
});
await pause(300);
const compose = await page.evaluate(() => {
  const r = document.getElementById('sfc-root').getBoundingClientRect();
  return { y: Math.floor(r.top + window.scrollY), height: Math.ceil(r.height) };
});
await page.setViewport({ width: WIDTH, height: compose.y + compose.height + 16 });
await pause(300);
await page.screenshot({ path: join(OUT, 'screenshot-compose.png'),
  clip: { x: 0, y: compose.y - 8, width: WIDTH, height: compose.height + 24 }, captureBeyondViewport: false });
console.log('  screenshot-compose.png');
await page.goto(`${BASE}/_reset`, { waitUntil: 'domcontentloaded' });

await page.close();
await browser.disconnect();
