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
const { Cryptor } = require('../js/crypto.js');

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

const PASS = 'correct horse battery';

/** Route api.github.com on a page to an in-memory fake repository. */
function routeGitHub(gh) {
  return async (p) => {
    await p.route('https://api.github.com/**', async (route) => {
      const req = route.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (req.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: cors }); return; }
      const r = gh.handle(req.method(), req.url(), req.headers(), req.postData());
      await route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: JSON.stringify(r.json) });
    });
  };
}

async function connectGitHub(page) {
  await page.locator('details.github-setup summary').click();
  await page.getByLabel('Repository', { exact: true }).fill('club/data');
  await page.getByLabel('Access token').fill('tok-123');
  await page.getByRole('button', { name: 'Connect' }).click();
}

async function setPassphrase(page, pass) {
  await page.getByLabel('Passphrase', { exact: true }).fill(pass);
  await page.getByLabel('Type it again').fill(pass);
  await page.getByLabel('I understand').check();
  await page.getByRole('button', { name: 'Use this passphrase' }).click();
}

async function unlockWith(page, pass) {
  await page.locator('dialog input[type=password]').fill(pass);
  await page.getByRole('button', { name: 'Unlock' }).click();
}

/** What a repository file holds once decrypted. */
async function decrypted(env, name) {
  const c = await Cryptor.forEnvelope(PASS, env);
  return JSON.parse(await c.open(name, env));
}

async function githubMode(browser, url, errors) {
  // A new repository has no data files yet, so GitHub answers 404 three times; the browser logs each one.
  const ghErrors = [];
  const gh = fakeGitHub({ owner: 'club', repo: 'data', token: 'tok-123', files: { 'README.md': 'Made-up club data' } });
  const page = await newPage(browser, url, ghErrors, false, routeGitHub(gh));

  // Data kept in GitHub is always encrypted: a new data set asks for a passphrase first.
  await connectGitHub(page);
  await setPassphrase(page, PASS);
  await page.waitForSelector('#tabs:not([hidden])');
  await page.waitForSelector('input[type=file]', { state: 'attached' });

  await page.locator('input[type=file]').first().setInputFiles(xlsx('membership.xlsx', membershipBook()));
  await page.getByRole('button', { name: /^Import \d+ members/ }).click();
  await page.click('#tabs button[data-view="import"]');
  await page.locator('input[type=file]').nth(1).setInputFiles(xlsx('payments.xlsx', paymentsBook()));
  await page.getByRole('button', { name: /^Import \d+ payments/ }).click();
  await page.getByRole('button', { name: 'Save now' }).click();
  await page.waitForFunction(() => /^Saved to club\/data/.test(document.getElementById('save-status').textContent));
  let head = gh.head();
  for (const f of ['members.json', 'payments.json']) {
    assert.ok(JSON.parse(head.files.get(f)).encrypted, f + ' is stored encrypted');
  }
  assert.ok(!head.files.get('members.json').includes('Ashworth'), 'no member names in the stored file');
  assert.equal((await decrypted(JSON.parse(head.files.get('members.json')), 'members.json')).members.length, 6, 'members.json decrypts to the imported members');
  assert.equal((await decrypted(JSON.parse(head.files.get('payments.json')), 'payments.json')).payments.length, 5, 'payments.json decrypts to the imported payments');
  assert.equal(JSON.parse(head.files.get('settings.json')).format, 'club-membership', 'settings.json stays readable');
  assert.equal(head.files.get('README.md'), 'Made-up club data', 'other files in the repo are untouched');
  for (const c of gh.commits.values()) {
    for (const f of ['members.json', 'payments.json']) {
      const t = c.files.get(f);
      assert.ok(!t || JSON.parse(t).encrypted, 'no commit ever held plain ' + f);
    }
  }
  console.log('ok  github: new data asks for a passphrase and is only ever committed encrypted');

  // Reload the page: the repository is remembered, and opening asks for the passphrase.
  await page.reload();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await unlockWith(page, 'not the passphrase');
  await page.locator('dialog .error-box').waitFor();
  await unlockWith(page, PASS);
  await page.locator('tr.clickable', { has: page.locator('strong', { hasText: 'Ashworth' }) }).waitFor();
  console.log('ok  github: wrong passphrase refused, right one opens the saved members');

  // Settings shows encryption as always on, with no way to turn it off.
  await page.click('#tabs button[data-view="settings"]');
  await page.getByText('Always on for data kept in GitHub').waitFor();
  assert.equal(await page.getByRole('button', { name: /Turn off/ }).count(), 0, 'no way to turn encryption off');
  await page.click('#tabs button[data-view="members"]');

  // Someone else saves first: our save is refused and we can reload their version.
  const env = JSON.parse(gh.head().files.get('members.json'));
  const theirs = await (await Cryptor.forEnvelope(PASS, env)).seal('members.json',
    JSON.stringify({ format: 'club-membership', version: 2, members: [{ id: 'z', surname: 'Zed', initials: 'A', status: 'current', type: 'S' }] }));
  gh.externalCommit({ 'members.json': JSON.stringify(theirs) });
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
  const unexpected = ghErrors.filter((e) => !/status of (404|422)/.test(e));
  assert.deepEqual(unexpected, [], 'no unexpected page errors in GitHub mode');
  assert.equal(ghErrors.length - unexpected.length, 4, 'only the three expected 404s and the refused branch update');
  await page.context().close();

  // A repository that already holds plain data is converted: passphrase first, then saved encrypted.
  const plain = {
    'members.json': JSON.stringify({ format: 'club-membership', version: 2, members: [{ id: 'p', surname: 'Plainly', initials: 'A', status: 'current', type: 'S' }] }),
    'payments.json': JSON.stringify({ format: 'club-membership', version: 2, payments: [] }),
    'settings.json': JSON.stringify({ format: 'club-membership', version: 2, clubName: 'Made-up club' }),
  };
  const gh2 = fakeGitHub({ owner: 'club', repo: 'data', token: 'tok-123', files: plain });
  const page2 = await newPage(browser, url, errors, false, routeGitHub(gh2));
  await connectGitHub(page2);
  await setPassphrase(page2, PASS);
  await page2.locator('tr.clickable', { has: page2.locator('strong', { hasText: 'Plainly' }) }).waitFor();
  await page2.getByRole('button', { name: 'Save now' }).click();
  await page2.waitForFunction(() => /^Saved to club\/data/.test(document.getElementById('save-status').textContent));
  head = gh2.head();
  assert.ok(JSON.parse(head.files.get('members.json')).encrypted, 'plain members.json converted to encrypted');
  assert.ok(!head.files.get('members.json').includes('Plainly'), 'the converted file shows no names');
  console.log('ok  github: a repository with plain data is converted to encrypted');
  await page2.context().close();
}

/** A repository holding made-up encrypted data, as the app would have saved it. */
async function encryptedRepo(extra) {
  const c = await Cryptor.create(PASS);
  const members = { format: 'club-membership', version: 2, members: [{ id: 'a', surname: 'Readable', initials: 'A', status: 'current', type: 'S', indoor: 'N' }] };
  const payments = { format: 'club-membership', version: 2, payments: [] };
  const files = {
    'members.json': JSON.stringify(await c.seal('members.json', JSON.stringify(members))),
    'payments.json': JSON.stringify(await c.seal('payments.json', JSON.stringify(payments))),
    'settings.json': JSON.stringify({ format: 'club-membership', version: 2, clubName: 'Made-up club' }),
  };
  return fakeGitHub(Object.assign({ owner: 'club', repo: 'data', token: 'tok-123', files }, extra));
}

async function passphraseAndReadOnly(browser, url, errors) {
  // Changing the passphrase re-encrypts the files with the new one.
  const gh = await encryptedRepo();
  const pageErrors = []; // the refused branch update below is logged by the browser
  const page = await newPage(browser, url, pageErrors, false, routeGitHub(gh));
  await connectGitHub(page);
  await unlockWith(page, PASS);
  await page.locator('tr.clickable', { has: page.locator('strong', { hasText: 'Readable' }) }).waitFor();
  await page.click('#tabs button[data-view="settings"]');
  await page.getByRole('button', { name: 'Change passphrase…' }).click();
  await setPassphrase(page, 'a different passphrase');
  await page.getByRole('button', { name: 'Save now' }).click();
  await page.waitForFunction(() => /^Saved to club\/data/.test(document.getElementById('save-status').textContent));
  const env = JSON.parse(gh.head().files.get('members.json'));
  await assert.rejects(Cryptor.forEnvelope(PASS, env).then((c) => c.open('members.json', env)), 'the old passphrase no longer opens it');
  const c2 = await Cryptor.forEnvelope('a different passphrase', env);
  assert.equal(JSON.parse(await c2.open('members.json', env)).members[0].surname, 'Readable');
  console.log('ok  github: changing the passphrase re-encrypts the data');

  // If the branch has moved, Retry save writes this version over it, with no reload.
  gh.externalCommit({ 'README.md': 'changed elsewhere' });
  await page.click('#tabs button[data-view="members"]');
  await page.locator('tr.clickable').first().click();
  await page.getByRole('button', { name: 'Record a payment' }).click();
  await page.getByRole('button', { name: 'Fill in subs owed' }).click();
  await page.getByRole('button', { name: 'Record payment' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Save now' }).click();
  await page.getByRole('button', { name: 'Reload from GitHub' }).waitFor();
  await page.getByRole('button', { name: 'Retry save' }).click();
  await page.waitForFunction(() => /^Saved to club\/data/.test(document.getElementById('save-status').textContent));
  const penv = JSON.parse(gh.head().files.get('payments.json'));
  const pc = await Cryptor.forEnvelope('a different passphrase', penv);
  assert.equal(JSON.parse(await pc.open('payments.json', penv)).payments.length, 1, 'the payment was saved after Retry save');
  console.log('ok  github: Retry save writes our changes over a moved branch without reloading');
  assert.deepEqual(pageErrors.filter((e) => !/status of 422/.test(e)), [], 'no unexpected page errors');
  await page.context().close();

  // A read-only token opens the data but cannot change it.
  const ro = await encryptedRepo({ readOnly: true });
  const before = ro.head().files.get('members.json');
  const page2 = await newPage(browser, url, errors, false, routeGitHub(ro));
  await connectGitHub(page2);
  await unlockWith(page2, PASS);
  await page2.locator('tr.clickable', { has: page2.locator('strong', { hasText: 'Readable' }) }).waitFor();
  await page2.getByText('Read only: club/data').waitFor();
  assert.equal(await page2.getByRole('button', { name: 'Add member' }).isVisible(), false, 'no Add member');
  assert.equal(await page2.locator('#tabs button[data-view="import"]').isVisible(), false, 'no Import tab');
  await page2.locator('tr.clickable').first().click();
  assert.equal(await page2.locator('dialog input[type=text]').first().isDisabled(), true, 'member fields locked');
  assert.equal(await page2.getByRole('button', { name: 'Save', exact: true }).isVisible(), false, 'no Save in the member dialog');
  await page2.locator('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page2.click('#tabs button[data-view="payments"]');
  assert.equal(await page2.getByRole('button', { name: 'Record payment' }).isVisible(), false, 'no Record payment');
  await page2.click('#tabs button[data-view="settings"]');
  assert.equal(await page2.getByRole('button', { name: 'Change passphrase…' }).count(), 0, 'no passphrase change');
  assert.equal(await page2.getByRole('button', { name: 'Save settings' }).isDisabled(), true, 'settings locked');
  const got = [];
  page2.on('download', async (d) => { const f = await d.path(); got.push([d.suggestedFilename(), require('fs').readFileSync(f, 'utf8')]); });
  page2.once('dialog', (d) => d.accept());
  await page2.getByRole('button', { name: 'Export unencrypted JSON…' }).click();
  await page2.waitForFunction(() => /Downloaded 3/.test(document.getElementById('toast').textContent));
  await page2.waitForTimeout(300);
  assert.deepEqual(got.map((g) => g[0]).sort(), ['members.json', 'payments.json', 'settings.json'], 'three files downloaded');
  const exported = JSON.parse(got.find((g) => g[0] === 'members.json')[1]);
  assert.equal(exported.members[0].surname, 'Readable', 'members.json is plain, readable JSON');
  assert.ok(!exported.encrypted, 'not encrypted');
  assert.equal(ro.head().files.get('members.json'), before, 'nothing was written');
  console.log('ok  github: a read-only token opens the data with editing switched off');
  await page2.context().close();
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
  await page.click('#tabs button[data-view="settings"]');
  assert.equal(await page.getByText('Data encryption').count(), 0, 'encryption is not offered for folder storage');
  console.log('ok  folder mode: reload, Reopen shows the saved members; no encryption option');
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
    await passphraseAndReadOnly(browser, url, errors);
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
