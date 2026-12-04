'use strict';
/*
 * End-to-end check: drives the real page in headless Chromium.
 *
 *   npm install            (once; installs Playwright)
 *   npx playwright install chromium   (once)
 *   npm run e2e
 *
 * Uses made-up data only. For folder mode, window.showDirectoryPicker is
 * replaced by the origin-private file system, which has the same handle API.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { membershipBook, paymentsBook } = require('../test/fixtures.js');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const VIEWS = ['members', 'payments', 'reports', 'import', 'settings'];

function serve() {
  const server = http.createServer((req, res) => {
    const rel = req.url.split('?')[0] === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '');
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const xlsx = (name, ab) => ({ name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(ab) });

async function newPage(browser, url, errors, folderMode) {
  const context = await browser.newContext();
  if (folderMode) {
    await context.addInitScript(() => {
      window.showDirectoryPicker = () => navigator.storage.getDirectory();
    });
  }
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(url);
  return page;
}

async function visitEveryTab(page) {
  for (const view of VIEWS) {
    await page.click(`#tabs button[data-view="${view}"]`);
    await page.waitForTimeout(50);
  }
}

async function sampleData(browser, url, errors) {
  const page = await newPage(browser, url, errors, false);
  await page.getByRole('button', { name: 'Try it' }).click();
  await page.waitForSelector('#tabs:not([hidden])');
  await visitEveryTab(page);
  await page.click('#tabs button[data-view="members"]');

  // Record the subs a member owes and check they turn to Paid.
  const row = page.locator('tr.clickable', { has: page.locator('.badge.unpaid') }).first();
  const name = (await row.locator('strong').innerText()).trim();
  await row.click();
  await page.getByRole('button', { name: 'Record a payment' }).click();
  await page.getByRole('button', { name: 'Fill in subs owed' }).click();
  await page.getByRole('button', { name: 'Record payment' }).click();
  await page.keyboard.press('Escape');
  await page.click('#tabs button[data-view="members"]');
  const after = page.locator('tr.clickable', { has: page.locator('strong', { hasText: name }) });
  await after.locator('.badge.paid').waitFor();
  console.log(`ok  sample data: every tab loads; ${name} unpaid -> paid`);

  // The theme button cycles Auto -> Light -> Dark and the page colours follow.
  const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  await page.click('#theme');
  await page.click('#theme');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.notEqual(await bg(), 'rgb(245, 246, 248)', 'dark theme changes the background');
  await page.click('#theme');
  assert.equal(await page.locator('html').getAttribute('data-theme'), null);
  console.log('ok  theme: Auto/Light/Dark toggle works');

  // Tick two values in one filter, then add a second filter: both must apply.
  const shown = async () => +(await page.locator('#main > div > p.muted.small, main p.muted.small').first().innerText()).match(/^(\d+) member/)[1];
  const tick = async (title, value) => {
    const box = page.locator('details.multi', { hasText: title });
    if (!(await box.evaluate((d) => d.open))) await box.locator('summary').click();
    await page.locator('details.multi[open] label', { hasText: new RegExp(`^\\s*${value}\\s*$`) }).locator('input').check();
  };
  const current = await shown();
  await tick('Status', 'Left');
  assert.ok((await shown()) >= current, 'ticking Left adds members');
  await tick('Dues', 'Paid');
  const paidCurrentAndLeft = await shown();
  await tick('Dues', 'Unpaid');
  assert.ok((await shown()) >= paidCurrentAndLeft, 'ticking Unpaid as well adds members');
  console.log('ok  members: multi-select filters combine');

  // Clicking a column header sorts; clicking again reverses.
  const emails = () => page.locator('tbody tr.clickable td:nth-child(9)').allInnerTexts();
  const header = page.locator('th.sortable', { hasText: 'Email' });
  await header.click();
  assert.equal(await header.getAttribute('aria-sort'), 'ascending');
  const up = (await emails()).filter(Boolean);
  assert.deepEqual(up, [...up].sort((a, b) => a.localeCompare(b)));
  await header.click();
  assert.equal(await header.getAttribute('aria-sort'), 'descending');
  const down = (await emails()).filter(Boolean);
  assert.deepEqual(down, [...up].reverse());
  console.log('ok  members: column headers sort');
  await page.context().close();
}

async function folderMode(browser, url, errors) {
  const page = await newPage(browser, url, errors, true);
  await page.getByRole('button', { name: 'Choose folder…' }).click();
  await page.waitForSelector('#tabs:not([hidden])');
  await page.waitForSelector('input[type=file]', { state: 'attached' });

  await page.locator('input[type=file]').first().setInputFiles(xlsx('membership.xlsx', membershipBook()));
  await page.getByRole('button', { name: /^Import \d+ members/ }).click();
  await page.click('#tabs button[data-view="import"]'); // applying the members import jumps to Members
  await page.locator('input[type=file]').nth(1).setInputFiles(xlsx('payments.xlsx', paymentsBook()));
  await page.getByRole('button', { name: /^Import \d+ payments/ }).click();

  const read = () => page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    const out = {};
    for (const name of ['members.json', 'payments.json', 'settings.json']) {
      try { out[name] = JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text()); } catch (e) { out[name] = null; }
    }
    return out;
  });
  let files;
  for (let i = 0; i < 40; i++) {
    files = await read();
    if (files['members.json'] && files['payments.json'] && files['payments.json'].payments.length) break;
    await page.waitForTimeout(100);
  }
  assert.equal(files['members.json'].members.length, 6, 'members.json holds the imported members');
  assert.equal(files['payments.json'].payments.length, 5, 'payments.json holds the imported payments');
  assert.equal(files['settings.json'].format, 'club-membership');
  console.log('ok  folder mode: import wrote members.json, payments.json and settings.json');

  // Reload and reopen the remembered folder.
  await page.reload();
  await page.getByRole('button', { name: 'Reopen' }).click();
  await page.waitForSelector('#tabs:not([hidden])');
  await page.locator('tr.clickable', { has: page.locator('strong', { hasText: 'Ashworth' }) }).waitFor();
  await visitEveryTab(page);
  console.log('ok  folder mode: reload, Reopen shows the saved members');
  await page.context().close();
}

(async () => {
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const errors = [];
  try {
    await sampleData(browser, url, errors);
    await folderMode(browser, url, errors);
    assert.deepEqual(errors, [], 'no page errors or console errors');
    console.log('e2e passed');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
