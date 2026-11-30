import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub } from '../src/github.js';

test('readText: through the API with the token, raw media type, on the base branch', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push([String(url), init]); return { status: 200, ok: true, text: async () => 'x' }; };
  const gh = new GitHub('secret-token');
  assert.equal(await gh.readText('logo/fr/star/trafic.json'), 'x');
  const [url, init] = calls[0];
  assert.equal(url, 'https://api.github.com/repos/HexaTransit/Assets/contents/logo/fr/star/trafic.json?ref=main');
  assert.equal(init.headers.Accept, 'application/vnd.github.raw+json');
  assert.equal(init.headers.Authorization, 'Bearer secret-token');
});

test('readText: special characters of a path are encoded', async () => {
  let url;
  globalThis.fetch = async (u) => { url = String(u); return { status: 200, ok: true, text: async () => '' }; };
  await new GitHub('t').readText('logo/fr/x y/é#.csv');
  assert.ok(url.includes('/contents/logo/fr/x%20y/%C3%A9%23.csv?'), url);
});

test('readText: a missing file is null, other errors say which file', async () => {
  globalThis.fetch = async () => ({ status: 404, ok: false });
  assert.equal(await new GitHub('t').readText('logo/fr/none.json'), null);
  globalThis.fetch = async () => ({ status: 403, ok: false });
  await assert.rejects(new GitHub('t').readText('logo/fr/a.json'), /Cannot read logo\/fr\/a\.json \(403\)/);
  globalThis.fetch = async () => { throw new TypeError('NetworkError when attempting to fetch resource.'); };
  await assert.rejects(new GitHub('t').readText('logo/fr/a.json'), /Cannot read logo\/fr\/a\.json: NetworkError/);
  globalThis.fetch = async () => ({ status: 401, ok: false });
  await assert.rejects(new GitHub('t').readText('logo/fr/a.json'), (e) => e.status === 401);
});

test('readText after listFiles: by blob id, no file name in the address, unknown files cost no request', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init]);
    if (String(url).includes('/git/trees/')) {
      return { status: 200, ok: true, json: async () => ({ truncated: false, tree: [
        { type: 'blob', path: 'logo/fr/idf/trafic.json', sha: 'abc123' },
        { type: 'blob', path: 'logo/fr/idf/lines_picto.csv', sha: 'def456' },
        { type: 'tree', path: 'logo/fr', sha: 'zzz' },
      ] }) };
    }
    return { status: 200, ok: true, text: async () => 'content' };
  };
  const gh = new GitHub('tok');
  assert.deepEqual([...await gh.listFiles()].sort(), ['logo/fr/idf/lines_picto.csv', 'logo/fr/idf/trafic.json']);
  assert.equal(await gh.readText('logo/fr/idf/trafic.json'), 'content');
  const url = calls.at(-1)[0];
  assert.equal(url, 'https://api.github.com/repos/HexaTransit/Assets/git/blobs/abc123');
  assert.ok(!/trafic|json|logo/.test(url), 'nothing in the address can be matched by a content blocker');
  assert.equal(calls.at(-1)[1].headers.Accept, 'application/vnd.github.raw+json');
  const before = calls.length;
  assert.equal(await gh.readText('logo/fr/idf/rules.json'), null);
  assert.equal(calls.length, before, 'a file that is not in the repository needs no request');
});
