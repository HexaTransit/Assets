import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub } from '../src/github.js';

test('readText: simple GET with a unique URL, no cache mode and no headers (no CORS preflight)', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push([String(url), init]); return { status: 200, ok: true, text: async () => 'x' }; };
  const gh = new GitHub('token');
  assert.equal(await gh.readText('logo/fr/star/trafic.json'), 'x');
  await gh.readText('logo/fr/star/trafic.json');
  const [url, init] = calls[0];
  assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/HexaTransit\/Assets\/main\/logo\/fr\/star\/trafic\.json\?cb=\d+$/);
  assert.equal(init, undefined, 'no cache mode, no headers: any of them triggers a preflight that GitHub refuses');
});

test('readText: a missing file is null', async () => {
  globalThis.fetch = async () => ({ status: 404, ok: false });
  assert.equal(await new GitHub('t').readText('logo/fr/none.json'), null);
});
