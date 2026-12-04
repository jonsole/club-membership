'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Cryptor, WrongPassphrase, isEncrypted } = require('../js/crypto.js');

const FAST = 1000; // few rounds so the tests run quickly; the app uses 600000

test('seal and open round-trip, including non-ASCII text', async () => {
  const c = await Cryptor.create('correct horse', FAST);
  const text = '{"members":[{"surname":"Zoë O\'Neill","note":"£28 – ✓"}]}\n';
  const env = await c.seal('members.json', text);
  assert.ok(isEncrypted(env));
  assert.ok(!JSON.stringify(env).includes('Neill'), 'the envelope does not contain the plain text');
  const again = await Cryptor.forEnvelope('correct horse', env);
  assert.equal(await again.open('members.json', env), text);
});

test('a wrong passphrase is refused', async () => {
  const c = await Cryptor.create('right one', FAST);
  const env = await c.seal('members.json', '{}');
  const other = await Cryptor.forEnvelope('wrong one', env);
  await assert.rejects(() => other.open('members.json', env), WrongPassphrase);
});

test('tampered data, or a file renamed to another, is refused', async () => {
  const c = await Cryptor.create('pass', FAST);
  const env = await c.seal('members.json', '{"a":1}');
  await assert.rejects(() => c.open('payments.json', env), WrongPassphrase); // name is authenticated
  const bad = JSON.parse(JSON.stringify(env));
  bad.encrypted.data = bad.encrypted.data.slice(0, -4) + 'AAAA';
  await assert.rejects(() => c.open('members.json', bad), WrongPassphrase);
});

test('unchanged text keeps its ciphertext, changed text gets a fresh one', async () => {
  const c = await Cryptor.create('pass', FAST);
  const a = await c.seal('members.json', 'one');
  assert.equal(await c.seal('members.json', 'one'), a);
  const b = await c.seal('members.json', 'two');
  assert.notEqual(b.encrypted.data, a.encrypted.data);
  assert.notEqual(b.encrypted.iv, a.encrypted.iv); // never reuse an iv
});

test('a key made for a file can tell whether it matches another file', async () => {
  const c = await Cryptor.create('pass', FAST);
  const env = await c.seal('members.json', 'x');
  assert.ok(c.matches(env));
  const d = await Cryptor.create('pass', FAST); // new salt
  assert.ok(!d.matches(env));
});

test('plain files are not mistaken for encrypted ones', () => {
  assert.equal(isEncrypted({ format: 'club-membership', version: 2, members: [] }), false);
  assert.equal(isEncrypted(null), false);
  assert.equal(isEncrypted([]), false);
});
