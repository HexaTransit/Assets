// End-to-end harness: the real editor in a real Chrome, GitHub / Transitous / tiles answered locally
// from the files of the repository. Usage: import { launch } from './harness.mjs'
import http from 'node:http';
import { createReadStream, readFileSync, statSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, extname } from 'node:path';
import zlib from 'node:zlib';
import { chromium } from 'playwright-core';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.map': 'application/json' };
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

// A synthetic map tile (roads, a park, some water) so that screenshots look like a map without
// asking a tile server for anything.
function crc32(buf) {
  let c; let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
export function fakeTile() {
  const W = 256;
  const raw = Buffer.alloc((W * 4 + 1) * W);
  for (let y = 0; y < W; y++) {
    raw[y * (W * 4 + 1)] = 0;
    for (let x = 0; x < W; x++) {
      let c = [242, 239, 233];
      if (x > 20 && x < 120 && y > 150 && y < 230) c = [200, 230, 190];
      if (x > 170 && y < 70) c = [170, 211, 223];
      const dv = Math.abs(((x + 40) % 96) - 3); const dh = Math.abs(((y + 10) % 128) - 3);
      if (dv < 4 || dh < 4) c = [255, 255, 255];
      if (dv === 4 || dh === 4) c = [214, 205, 198];
      const o = y * (W * 4 + 1) + 1 + x * 4;
      raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(W, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export async function launch(repo, { headless = true, viewport = { width: 1280, height: 900 }, colorScheme = 'light' } = {}) {
  // static server for the editor
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let file = join(repo, decodeURIComponent(url.pathname));
    if (url.pathname.endsWith('/')) file = join(file, 'index.html');
    if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  // fake tree of the repository (sha = index)
  const files = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' }).split('\n').filter((f) => f.startsWith('logo/'));
  const tree = files.map((path, i) => ({ type: 'blob', path, sha: `sha${i}` }));
  const bySha = new Map(tree.map((e) => [e.sha, e.path]));

  const browser = await chromium.launch({ channel: 'chrome', headless });
  const context = await browser.newContext({ viewport, colorScheme });
  const TILE = fakeTile();
  const log = { requests: [], tiles: 0, failed: [] };
  // A small fake of the GitHub API used to send a pull request (fork, branch, commit, PR, checks).
  const backend = {
    heads: new Map([['main', 'basecommit0']]), patches: [], commits: [], trees: [], blobs: [], pulls: [], checkRuns: [], statuses: [], comments: [],
    merged: false, closed: false, counter: 0,
  };
  await context.addInitScript(() => { sessionStorage.setItem('assets-editor-token', 'fake-token'); });

  await context.route('https://api.github.com/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (url.pathname === '/user') return json({ login: 'tester', avatar_url: '' });
    const method = route.request().method();
    const path = url.pathname;
    const body = route.request().postData() ? JSON.parse(route.request().postData()) : null;
    const send = (status, data) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(data) });
    if (method === 'GET' && path === '/repos/HexaTransit/Assets/git/ref/heads/main') return json({ object: { sha: 'basecommit0' } });
    if (method === 'GET' && /^\/repos\/tester\/Assets\/git\/ref\/heads\/(.+)$/.test(path)) {
      const sha = backend.heads.get(decodeURIComponent(path.split('/heads/')[1]));
      return sha ? json({ object: { sha } }) : send(404, { message: 'Not Found' });
    }
    if (method === 'POST' && path.endsWith('/merge-upstream')) return json({ message: 'Successfully fetched and fast-forwarded from upstream.' });
    if (method === 'POST' && path.endsWith('/forks')) return send(202, {});
    if (method === 'GET' && path === '/repos/tester/Assets') return json({ full_name: 'tester/Assets' });
    if (method === 'GET' && path.endsWith('/git/commits/basecommit0')) return json({ tree: { sha: 'T0' } });
    if (method === 'POST' && path === '/repos/tester/Assets/git/refs') { backend.heads.set(body.ref.replace('refs/heads/', ''), body.sha); return send(201, {}); }
    if (method === 'POST' && path.endsWith('/git/blobs')) { backend.blobs.push(body); return send(201, { sha: `blob${++backend.counter}` }); }
    if (method === 'POST' && path.endsWith('/git/trees')) { backend.trees.push(body); return send(201, { sha: `tree${++backend.counter}` }); }
    if (method === 'POST' && path.endsWith('/git/commits')) { const sha = `commit${++backend.counter}`; backend.commits.push({ ...body, sha }); return send(201, { sha }); }
    if (method === 'PATCH' && /\/git\/refs\/heads\/(.+)$/.test(path)) {
      const branch = decodeURIComponent(path.split('/heads/')[1]);
      backend.heads.set(branch, body.sha); backend.patches.push({ branch, ...body }); return json({});
    }
    if (method === 'POST' && path === '/repos/HexaTransit/Assets/pulls') {
      const pr = { number: 100 + backend.pulls.length, branch: body.head.split(':')[1], request: body };
      backend.pulls.push(pr);
      return send(201, { number: pr.number, html_url: `https://github.com/HexaTransit/Assets/pull/${pr.number}`, state: 'open', merged: false, head: { sha: backend.heads.get(pr.branch) } });
    }
    const pullGet = /^\/repos\/HexaTransit\/Assets\/pulls\/(\d+)$/.exec(path);
    if (method === 'GET' && pullGet) {
      const pr = backend.pulls.find((x) => x.number === Number(pullGet[1]));
      if (!pr) return send(404, { message: 'Not Found' });
      return json({ number: pr.number, html_url: `https://github.com/HexaTransit/Assets/pull/${pr.number}`, state: backend.closed || backend.merged ? 'closed' : 'open', merged: backend.merged, head: { sha: backend.heads.get(pr.branch) } });
    }
    if (method === 'GET' && /\/commits\/[^/]+\/check-runs$/.test(path)) return json({ check_runs: backend.checkRuns });
    if (method === 'GET' && /\/commits\/[^/]+\/status$/.test(path)) return json({ statuses: backend.statuses });
    if (method === 'GET' && /\/issues\/\d+\/comments$/.test(path)) return json(backend.comments);
    if (url.pathname.endsWith('/git/trees/main')) return json({ truncated: false, tree });
    const blob = /\/git\/blobs\/(sha\d+)$/.exec(url.pathname);
    if (blob) {
      const path = bySha.get(blob[1]);
      return route.fulfill({ status: 200, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(join(repo, path)).toString('utf8').replace(/\r\n/g, '\n') });
    }
    log.requests.push(url.pathname);
    return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '{}' });
  });
  await context.route('https://raw.githubusercontent.com/**', async (route) => {
    if (!new URL(route.request().url()).pathname.startsWith('/HexaTransit/Assets/')) {
      // the Transitous feed lists (public-transport/transitous) and other repositories
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"sources":[]}' });
    }
    const path = decodeURIComponent(new URL(route.request().url()).pathname.split('/').slice(4).join('/'));
    const file = join(repo, path);
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: TYPES[extname(file)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) });
  });
  await context.route('https://api.transitous.org/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '[]' }));
  await context.route('https://tile.openstreetmap.org/**', (route) => { log.tiles++; return route.fulfill({ status: 200, contentType: 'image/png', body: TILE }); });
  await context.route('https://avatars.githubusercontent.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1x1 }));

  const page = await context.newPage();
  const errors = [];
  page.on('response', (r) => { if (r.status() >= 400) log.failed.push(`${r.status()} ${r.url()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(`http://127.0.0.1:${port}/editor/`);
  return { page, errors, log, backend, port, close: async () => { await browser.close(); server.close(); } };
}
