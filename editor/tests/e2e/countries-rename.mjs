// SVG logos, editing a country, renaming a network (and sending it), in a real Chrome with a fake GitHub.
// node countries-rename.mjs <path of the repository> <folder for the screenshots>
import { launch } from './harness.mjs';

const repo = process.argv[2];
const out = process.argv[3];
const ok = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!cond) process.exitCode = 1; };
const t = await launch(repo, { viewport: { width: 1300, height: 1000 } });
const { page, backend } = t;
const model = () => page.evaluate(async () => {
  const S = await import('/editor/src/state.js');
  return {
    changes: S.computeChanges().map((c) => `${c.kind}:${c.path}`),
    errors: S.collectProblems().errors,
    uploads: [...S.state.uploads].map(([p, u]) => {
      const view = new DataView(u.bytes.buffer, u.bytes.byteOffset);
      return [p, [...u.bytes.slice(0, 4)], view.getUint32(16), view.getUint32(20)];
    }),
  };
});
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="#d62d20"/></svg>';
const star = () => page.locator('.tile', { has: page.locator('.name', { hasText: /^star$/ }) });

await page.waitForSelector('.tiles');
await page.click('.tile:has-text("France")');

// ---- SVG logo
await star().first().click();
await page.waitForSelector('table tbody tr');
await page.click('button:has-text("Add a line")');
const row = page.locator('tbody tr').last();
await row.locator('input[aria-label="line_id"]').fill('SVG-1');
await row.locator('input[aria-label="Line name"]').fill('Svg line');
await row.locator('.logo-field input[type=file]').setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SVG) });
await page.waitForFunction(() => document.querySelector('tbody tr:last-child .logo-field .hint')?.textContent.includes('converted from SVG'));
const m1 = await model();
const up = m1.uploads.find(([p]) => p.endsWith('.png'));
ok('an SVG logo is converted to PNG', up && up[1].join() === '137,80,78,71', JSON.stringify(up?.slice(0, 2)));
ok('at 512 px on its longest side, same proportions', up && up[2] === 512 && up[3] === 256, `${up?.[2]}x${up?.[3]}`);
ok('and sent as a png', m1.changes.some((c) => c.startsWith('added:') && c.endsWith('.png')));
await page.screenshot({ path: out + '/svg-logo.png' });
await row.locator('.logo-field input[type=file]').setInputFiles({ name: 'evil.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
await page.waitForFunction(() => document.querySelector('tbody tr:last-child .logo-field .hint')?.textContent.includes('scripts'));
ok('an SVG with a script is refused', true);
await page.click('tbody tr:last-child button:has-text("Delete")');

// ---- Edit a country
await page.click('button[role=tab]:has-text("Browse")');
await page.click('button[aria-label="Edit France"]');
await page.waitForSelector('input[aria-label="English name"]');
ok('the form shows the current names', await page.locator('input[aria-label="English name"]').inputValue() === 'France' && await page.locator('input[aria-label="Country code"]').isDisabled());
await page.fill('input[aria-label="English name"]', 'France (test)');
await page.click('button:has-text("Add a language")');
await page.fill('input[aria-label="Language code"]', 'de');
await page.fill('.grid2 input[aria-label="Name"]', 'Frankreich');
await page.locator('input[type=file][accept="image/png,image/svg+xml,.svg"]').setInputFiles({ name: 'flag.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SVG) });
await page.waitForSelector('.card .flag[alt="Flag"]');
await page.screenshot({ path: out + '/country-edit.png' });
await page.click('button:has-text("Save the changes")');
const m2 = await model();
ok('country.json and the flag are modified', m2.changes.includes('modified:logo/fr/country.json') && m2.changes.includes('modified:logo/fr/flag.png'), m2.changes.join(' | '));
ok('no outline change when none was given', !m2.changes.some((c) => c.endsWith('shape.svg')));
ok('the tile says edited', (await page.locator('.tile:has-text("France (test)")').first().innerText()).includes('edited'));
const text = await page.evaluate(async () => (await import('/editor/src/state.js')).computeChanges().find((c) => c.path === 'logo/fr/country.json').text);
ok('keeps the layout and the other keys', JSON.parse(text).code === 'fr' && JSON.parse(text).name.de === 'Frankreich' && text.includes('\n  "name": {'));

// ---- Rename a network
await page.click('.tile:has-text("France (test)")');
await page.click('button[aria-label="Rename fr-star"]');
await page.fill('input[aria-label="New folder name"]', 'Bad Name');
await page.click('button:has-text("Rename"):not([aria-label])');
await page.waitForFunction(() => document.querySelector('.card p.err')?.textContent.includes('lowercase'));
ok('a bad folder name is explained', true);
await page.fill('input[aria-label="New folder name"]', 'rennes-star');
await page.click('button:has-text("Rename"):not([aria-label])');
await page.waitForSelector('table tbody tr');
await page.click('button[role=tab]:has-text("Browse")');
const tiles = await page.locator('.tiles').nth(1).innerText();
ok('the old network is struck out, the new one shown', tiles.includes('renamed → fr-rennes-star') && tiles.includes('renamed from fr-star'));
const m3 = await model();
ok('every file moves to the new folder and the old ones are removed', m3.changes.filter((c) => c.startsWith('removed:logo/fr/star/')).length >= 3 && m3.changes.some((c) => c.startsWith('added:logo/fr/rennes-star/lines_picto.csv')));
ok('no error', m3.errors.length === 0, JSON.stringify(m3.errors));
await page.screenshot({ path: out + '/rename.png' });

// send everything
await page.click('button[role=tab]:has-text("Review")');
await page.click('button:has-text("Open the pull request")');
await page.waitForSelector('.pr-card');
const entries = backend.trees[0].tree;
const moved = entries.filter((e) => e.path.startsWith('logo/fr/rennes-star/') && e.sha && e.sha.startsWith('sha'));
const removed = entries.filter((e) => e.path.startsWith('logo/fr/star/') && e.sha === null);
ok('files are moved by blob id (not downloaded again)', moved.length >= 2, `${moved.length} moved`);
ok('the old folder is removed', removed.length >= 3, `${removed.length} removed`);
const contents = backend.blobs.map((b) => b.content).filter((c) => typeof c === 'string');
const csv = contents.find((c) => c.startsWith('agency_id;'));
ok('lines_picto.csv now says fr-rennes-star', csv && !csv.includes('fr-star;') && csv.includes('fr-rennes-star;'));
const trafic = contents.find((c) => c.includes('"companyId"'));
ok('and trafic.json too', trafic && JSON.parse(trafic).companyId === 'fr-rennes-star');
ok('the pull request is titled after the rename', backend.pulls[0].request.title.includes('rename fr-star → fr-rennes-star'), backend.pulls[0].request.title);

const real = t.errors.filter((e) => !/frame-ancestors/.test(e));
ok('no console error', real.length === 0, JSON.stringify([...new Set(t.log.failed)].slice(0, 6)));
await t.close();
