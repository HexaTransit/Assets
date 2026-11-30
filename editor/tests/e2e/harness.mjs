// End-to-end harness: the real editor in a real Chrome, GitHub / Transitous / tiles answered locally
// from the files of the repository. Usage: import { launch } from './harness.mjs'
import http from 'node:http';
import { createReadStream, readFileSync, statSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, extname } from 'node:path';
import { chromium } from 'playwright-core';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.map': 'application/json' };
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

export async function launch(repo, { headless = true, viewport = { width: 1280, height: 900 }, tileColor = null } = {}) {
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
  const context = await browser.newContext({ viewport });
  const log = { requests: [], tiles: 0 };
  await context.addInitScript(() => { sessionStorage.setItem('assets-editor-token', 'fake-token'); });

  await context.route('https://api.github.com/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (url.pathname === '/user') return json({ login: 'tester', avatar_url: '' });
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
    const path = decodeURIComponent(new URL(route.request().url()).pathname.split('/').slice(4).join('/'));
    const file = join(repo, path);
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: TYPES[extname(file)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) });
  });
  await context.route('https://api.transitous.org/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '[]' }));
  await context.route('https://tile.openstreetmap.org/**', (route) => { log.tiles++; return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1x1 }); });
  await context.route('https://avatars.githubusercontent.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1x1 }));

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(`http://127.0.0.1:${port}/editor/`);
  return { page, errors, log, port, close: async () => { await browser.close(); server.close(); } };
}
