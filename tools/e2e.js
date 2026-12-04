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
const { fakeGitHub } = require('../test/fakegithub.js');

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

async function newPage(browser, url, errors, folderMode, setup) {
  const context = await browser.newContext();
  if (folderMode) {
    await context.addInitScript(() => {
      window.showDirectoryPicker = () => navigator.storage.getDirectory();
    });
  }
  const page = await context.newPage();
  if (setup) await setup(page);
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

async function githubMode(browser, url, errors) {
  // A new repository has no data files yet, so GitHub answers 404 three times; the browser logs each one.
  const ghErrors = [];
  const gh = fakeGitHub({ owner: 'club', repo: 'data', token: 'tok-123', files: { 'README.md': 'Made-up club data' } });
  const page = await newPage(browser, url, ghErrors, false, async (p) => {
    await p.route('https://api.github.com/**', async (route) => {
      const req = route.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (req.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: cors }); return; }
      const r = gh.handle(req.method(), req.url(), req.headers(), req.postData());
      await route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: JSON.stringify(r.json) });
    });
  });

  await page.locator('details.github-setup summary').click();
  await page.getByLabel('Repository', { exact: true }).fill('club/data');
  await page.getByLabel('Access token').fill('tok-123');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.waitForSelector('#tabs:not([hidden])');
  await page.waitForSelector('input[type=file]', { state: 'attached' });

  await page.locator('input[type=file]').first().setInputFiles(xlsx('membership.xlsx', membershipBook()));
  await page.getByRole('button', { name: /^Import \d+ members/ }).click();
  await page.click('#tabs button[data-view="import"]');
  await page.locator('input[type=file]').nth(1).setInputFiles(xlsx('payments.xlsx', paymentsBook()));
  await page.getByRole('button', { name: /^Import \d+ payments/ }).click();
  await page.getByRole('button', { name: 'Save now' }).click();
  await page.waitForFunction(() => /^Saved to club\/data/.test(document.getElementById('save-status').textContent));
  const head = gh.head();
  assert.equal(JSON.parse(head.files.get('members.json')).members.length, 6, 'members.json committed');
  assert.equal(JSON.parse(head.files.get('payments.json')).payments.length, 5, 'payments.json committed');
  assert.equal(head.files.get('README.md'), 'Made-up club data', 'other files in the repo are untouched');
  console.log('ok  github: connect, import and save made a commit');

  // Reload the page: the repository is remembered and opens with one click.
  await page.reload();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.locator('tr.clickable', { has: page.locator('strong', { hasText: 'Ashworth' }) }).waitFor();
  console.log('ok  github: reload, Open shows the saved members');

  // Someone else saves first: our save is refused and we can reload their version.
  gh.externalCommit({ 'members.json': JSON.stringify({ format: 'club-membership', version: 2, members: [{ id: 'z', surname: 'Zed', initials: 'A', status: 'current', type: 'S' }] }) });
  await page.locator('tr.clickable').first().click();
  await page.getByRole('button', { name: 'Record a payment' }).click();
  await page.getByRole('button', { name: 'Fill in subs owed' }).click();
  await page.getByRole('button', { name: 'Record payment' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Save now' }).click();
  await page.getByRole('button', { name: 'Reload from GitHub' }).waitFor();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Reload from GitHub' }).click();
  await page.locator('tr.clickable', { has: page.locator('strong', { hasText: 'Zed' }) }).waitFor();
  console.log('ok  github: a save after someone else saved is refused, then reload shows their data');
  const unexpected = ghErrors.filter((e) => !/status of 404/.test(e));
  assert.deepEqual(unexpected, [], 'no unexpected page errors in GitHub mode');
  assert.equal(ghErrors.length - unexpected.length, 3, 'only the three expected 404s');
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
    await githubMode(browser, url, errors);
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
