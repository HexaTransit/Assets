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

test('submit refuses to overwrite files that changed on the base branch since they were read', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/git/trees/')) return { status: 200, ok: true, json: async () => ({ truncated: false, tree: [{ type: 'blob', path: 'logo/fr/x/lines_picto.csv', sha: 'NEW' }] }) };
    return { status: 200, ok: true, json: async () => ({}) };
  };
  const gh = new GitHub('t');
  const steps = [];
  await assert.rejects(
    gh.submit({
      login: 'u', branch: 'b', title: 't', body: '', message: 'm', onStep: (s) => steps.push(s),
      changes: [{ path: 'logo/fr/x/lines_picto.csv', text: 'x', kind: 'modified' }],
      baseShas: new Map([['logo/fr/x/lines_picto.csv', 'OLD']]),
    }),
    (e) => e.status === 409 && /changed on the main branch since you read them: logo\/fr\/x\/lines_picto\.csv/.test(e.message));
  assert.ok(!calls.some((u) => u.includes('/forks') || u.includes('/git/refs') || u.includes('/pulls')), 'nothing was written');
});

test('submit goes on when the files are unchanged', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(`${init?.method || 'GET'} ${new URL(String(url)).pathname}`);
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/git/trees/main')) return { status: 200, ok: true, json: async () => ({ truncated: false, tree: [{ type: 'blob', path: 'a', sha: 'S' }] }) };
    if (path.endsWith('/forks')) return { status: 202, ok: true, json: async () => ({}) };
    if (path === '/repos/u/Assets') return { status: 200, ok: true, json: async () => ({ full_name: 'u/Assets' }) };
    if (path.includes('/git/ref/heads/main')) return { status: 200, ok: true, json: async () => ({ object: { sha: 'BASE' } }) };
    if (path.includes('/git/commits/BASE')) return { status: 200, ok: true, json: async () => ({ tree: { sha: 'T0' } }) };
    if (path.endsWith('/git/blobs')) return { status: 201, ok: true, json: async () => ({ sha: 'B1' }) };
    if (path.endsWith('/git/trees')) return { status: 201, ok: true, json: async () => ({ sha: 'T1' }) };
    if (path.endsWith('/git/commits')) return { status: 201, ok: true, json: async () => ({ sha: 'C1' }) };
    if (path.endsWith('/pulls')) return { status: 201, ok: true, json: async () => ({ html_url: 'https://github.com/HexaTransit/Assets/pull/1', number: 1 }) };
    return { status: 200, ok: true, json: async () => ({}) };
  };
  const gh = new GitHub('t');
  const pr = await gh.submit({
    login: 'u', branch: 'b', title: 't', body: '', message: 'm', onStep() {},
    changes: [{ path: 'a', text: 'x', kind: 'modified' }], baseShas: new Map([['a', 'S']]),
  });
  assert.equal(pr.number, 1);
  assert.ok(calls.includes('POST /repos/HexaTransit/Assets/pulls'));
});

function fakeApi(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const call = { method: init.method || 'GET', path: u.pathname, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    const out = handler(call);
    return { status: out.status ?? 200, ok: (out.status ?? 200) < 400, json: async () => out.json ?? {}, text: async () => '' };
  };
  return calls;
}

const submitArgs = (extra = {}) => ({
  login: 'u', branch: 'editor/x', title: 't', body: '', message: 'm', onStep() {},
  changes: [{ path: 'a', text: 'x', kind: 'modified' }], ...extra,
});
const updateHandler = (headSha) => (c) => {
  if (c.path.endsWith('/forks')) return { status: 202 };
  if (c.path === '/repos/u/Assets') return { json: { full_name: 'u/Assets' } };
  if (c.path.endsWith('/git/ref/heads/main')) return { json: { object: { sha: 'BASE' } } };
  if (c.path.endsWith('/git/ref/heads/editor/x')) return { json: { object: { sha: headSha } } };
  if (c.path.includes('/git/commits/BASE')) return { json: { tree: { sha: 'T0' } } };
  if (c.path.endsWith('/git/blobs')) return { status: 201, json: { sha: 'B1' } };
  if (c.path.endsWith('/git/trees')) return { status: 201, json: { sha: 'T1' } };
  if (c.path.endsWith('/git/commits')) return { status: 201, json: { sha: 'C2' } };
  if (c.path.endsWith('/pulls/7')) return { json: { number: 7, html_url: 'https://github.com/HexaTransit/Assets/pull/7' } };
  return {};
};

test('submit with an existing pull request: force-updates its branch, opens no second one', async () => {
  const calls = fakeApi(updateHandler('OURS'));
  const pr = await new GitHub('t').submit(submitArgs({ existing: { number: 7, headSha: 'OURS' } }));
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.deepEqual(patch.body, { sha: 'C2', force: true });
  assert.ok(!calls.some((c) => c.method === 'POST' && (c.path.endsWith('/pulls') || c.path.endsWith('/git/refs'))));
  assert.deepEqual([pr.number, pr.headSha], [7, 'C2']);
});

test('submit with an existing pull request: a branch that moved is not overwritten', async () => {
  const calls = fakeApi(updateHandler('SOMEONE-ELSE'));
  await assert.rejects(new GitHub('t').submit(submitArgs({ existing: { number: 7, headSha: 'OURS' } })), (e) => e.status === 409 && /not made by this editor/.test(e.message));
  assert.ok(!calls.some((c) => c.method === 'PATCH'), 'nothing was written');
});

test('prStatus: checks and statuses become passed / failed / running / waiting', async () => {
  fakeApi((c) => {
    if (c.path.endsWith('/pulls/9')) return { json: { state: 'open', merged: false, html_url: 'u', head: { sha: 'H' } } };
    if (c.path.includes('/check-runs')) return { json: { check_runs: [
      { name: 'a', status: 'completed', conclusion: 'success', html_url: 'x' },
      { name: 'b', status: 'completed', conclusion: 'failure', html_url: 'x' },
      { name: 'c', status: 'in_progress', conclusion: null, html_url: 'x' },
      { name: 'd', status: 'completed', conclusion: 'action_required', html_url: 'x' },
      { name: 'e', status: 'completed', conclusion: 'skipped', html_url: 'x' },
    ] } };
    if (c.path.endsWith('/status')) return { json: { statuses: [{ context: 'conf', state: 'error', description: 'd', target_url: 'y' }] } };
    if (c.path.endsWith('/issues/9/comments')) return { json: [{ body: 'hello' }, { body: '<!-- app-conformity -->\nlog' }] };
    return {};
  });
  const st = await new GitHub('t').prStatus(9);
  assert.deepEqual(st.checks.map((c) => `${c.name}:${c.state}`), ['a:success', 'b:failure', 'c:pending', 'd:waiting', 'e:success', 'conf:failure']);
  assert.equal(st.conformityComment, '<!-- app-conformity -->\nlog');
  assert.equal(st.state, 'open');
});

test('prStatus: a merged pull request is "merged", not "closed"', async () => {
  fakeApi((c) => (c.path.endsWith('/pulls/9') ? { json: { state: 'closed', merged: true, html_url: 'u', head: { sha: 'H' } } } : { json: {} }));
  assert.equal((await new GitHub('t').prStatus(9)).state, 'merged');
});
