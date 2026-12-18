'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { GitHubStore, parseRepo, toBase64, fromBase64 } = require('../js/github.js');
const { fakeGitHub } = require('./fakegithub.js');

const cfg = { owner: 'club', repo: 'data', token: 'tok' };
const files = () => ({
  'settings.json': '{"clubName":"Test"}\n',
  'members.json': '{"members":[]}\n',
  'payments.json': '{"payments":[]}\n',
});
const setup = (extra) => {
  const gh = fakeGitHub(Object.assign({ owner: 'club', repo: 'data', token: 'tok', files: files() }, extra));
  return { gh, store: new GitHubStore(cfg, { fetch: gh.fetch }) };
};

test('parseRepo accepts owner/repo and github.com URLs', () => {
  assert.deepEqual(parseRepo('club/data'), { owner: 'club', repo: 'data' });
  assert.deepEqual(parseRepo(' https://github.com/club/data.git '), { owner: 'club', repo: 'data' });
  assert.equal(parseRepo('nonsense'), null);
});

test('base64 round-trips non-ASCII text', () => {
  const s = '£28 – Zoë, "naïve" ✓';
  assert.equal(fromBase64(toBase64(s)), s);
});

test('load reads the files from the default branch', async () => {
  const { store } = setup();
  const { raw, found } = await store.load();
  assert.equal(found, 3);
  assert.equal(raw.settings.clubName, 'Test');
  assert.deepEqual(raw.members, { members: [] });
});

test('load of a repo with no data files finds none', async () => {
  const { store } = setup({ files: { 'README.md': 'hi' } });
  assert.equal((await store.load()).found, 0);
});

test('save makes one commit with only the changed files', async () => {
  const { gh, store } = setup();
  await store.load();
  const next = Object.assign(files(), { 'members.json': '{"members":[{"id":"m1"}]}\n' });
  await store.save(next);
  const head = gh.head();
  assert.equal(head.message, 'Update club data (members)');
  assert.equal(head.files.get('members.json'), next['members.json']);
  assert.equal(head.files.get('settings.json'), files()['settings.json']); // carried over
  await store.save(next); // nothing changed: no new commit
  assert.equal(gh.head(), head);
});

test('save is refused, not overwritten, if someone else saved first', async () => {
  const { gh, store } = setup();
  await store.load();
  gh.externalCommit({ 'members.json': '{"members":[{"id":"theirs"}]}\n' });
  await assert.rejects(() => store.save(Object.assign(files(), { 'payments.json': '{"payments":[1]}\n' })),
    (e) => e.conflict === true && /Someone else/.test(e.message));
  assert.match(gh.head().files.get('members.json'), /theirs/);
  // Reloading picks up their change and saving works again.
  await store.load();
  await store.save(Object.assign(files(), { 'payments.json': '{"payments":[1]}\n', 'members.json': '{"members":[{"id":"theirs"}]}\n' }));
  assert.equal(gh.head().files.get('payments.json'), '{"payments":[1]}\n');
});

test('a bad token gives a clear error', async () => {
  const gh = fakeGitHub({ owner: 'club', repo: 'data', token: 'tok', files: files() });
  const store = new GitHubStore(Object.assign({}, cfg, { token: 'wrong' }), { fetch: gh.fetch });
  await assert.rejects(() => store.load(), (e) => e.status === 401 && /token/.test(e.message));
});

test('an empty repository explains what to do', async () => {
  const { store } = setup({ empty: true });
  await assert.rejects(() => store.load(), /add a README/);
});

test('the optional folder is used for every file', async () => {
  const gh = fakeGitHub({ owner: 'club', repo: 'data', token: 'tok', files: { 'club/members.json': '{"members":[]}\n' } });
  const store = new GitHubStore(Object.assign({}, cfg, { dir: '/club/' }), { fetch: gh.fetch });
  assert.equal((await store.load()).found, 1);
  await store.save({ 'settings.json': '{}\n', 'members.json': '{"members":[]}\n', 'payments.json': '{"payments":[]}\n' });
  assert.ok(gh.head().files.has('club/settings.json'));
  assert.ok(!gh.head().files.has('settings.json'));
});

test('a read-only token loads the data but cannot save', async () => {
  const { store } = setup({ readOnly: true });
  await store.load();
  assert.equal(store.canWrite, false);
  await assert.rejects(store.save({ 'members.json': '{"members":[1]}\n' }), (e) => e.status === 403);
});

test('a token that can write is reported as such', async () => {
  const { store } = setup();
  await store.load();
  assert.equal(store.canWrite, true);
});

test('a lagging branch lookup does not make our own next save look like a conflict', async () => {
  const { gh, store } = setup();
  await store.load();
  await store.save({ 'members.json': '{"members":[1]}\n' });
  gh.staleRefs(5);
  await store.save({ 'members.json': '{"members":[1,2]}\n' });
  assert.equal(gh.head().files.get('members.json'), '{"members":[1,2]}\n');
});

test('a refused branch update that is not a moved branch keeps the real reason', async () => {
  const { gh, store } = setup();
  await store.load();
  const handle = gh.handle;
  const fetch = async (url, init) => (init && init.method === 'PATCH'
    ? { ok: false, status: 422, json: async () => ({ message: 'Required status check is expected' }) }
    : gh.fetch(url, init));
  const s2 = new GitHubStore(cfg, { fetch, retryDelay: 0 });
  await s2.load();
  await assert.rejects(s2.save({ 'members.json': '{"members":[9]}\n' }), (e) => !e.conflict && /Required status check/.test(e.message));
  void handle;
});

test('a refusal while GitHub catches up is retried, not reported as someone else saving', async () => {
  const { gh } = setup();
  const store = new GitHubStore(cfg, { fetch: gh.fetch, retryDelay: 0 });
  await store.load();
  await store.save({ 'members.json': '{"members":[1]}\n' });
  gh.refuseUpdates(2);
  await store.save({ 'members.json': '{"members":[1,2]}\n' });
  assert.equal(gh.head().files.get('members.json'), '{"members":[1,2]}\n');
});

test('two saves started together both land, one after the other', async () => {
  const { gh } = setup();
  const store = new GitHubStore(cfg, { fetch: gh.fetch, retryDelay: 0 });
  await store.load();
  await Promise.all([
    store.save({ 'members.json': '{"members":[1]}\n' }),
    store.save({ 'payments.json': '{"payments":[1]}\n' }),
  ]);
  assert.equal(gh.head().files.get('members.json'), '{"members":[1]}\n');
  assert.equal(gh.head().files.get('payments.json'), '{"payments":[1]}\n');
});

test('a branch that really moved is still a conflict after retrying', async () => {
  const { gh } = setup();
  const store = new GitHubStore(cfg, { fetch: gh.fetch, retryDelay: 0 });
  await store.load();
  gh.externalCommit({ 'members.json': '{"members":["theirs"]}\n' });
  await assert.rejects(store.save({ 'members.json': '{"members":[1]}\n' }), (e) => e.conflict === true && /Someone else/.test(e.message));
});

test('takeOver lets a save go through after the branch moved, replacing what is there', async () => {
  const { gh, store } = setup();
  await store.load();
  gh.externalCommit({ 'members.json': '{"members":["theirs"]}\n' });
  await assert.rejects(store.save({ 'members.json': '{"members":[1]}\n' }), (e) => e.conflict);
  await store.takeOver();
  await store.save({ 'members.json': '{"members":[1]}\n' });
  assert.equal(gh.head().files.get('members.json'), '{"members":[1]}\n');
});
