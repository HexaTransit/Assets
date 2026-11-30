// The alerts page (trafic.json line groups) in a real Chrome: edit, add, move, delete, badge, translations, new network.
// node alerts.mjs <path of the repository> <folder for the screenshots>
import { launch } from './harness.mjs';

const repo = process.argv[2];
const out = process.argv[3];
const ok = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!cond) process.exitCode = 1; };
const t = await launch(repo, { viewport: { width: 1400, height: 1000 } });
const { page } = t;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const model = () => page.evaluate(async () => {
  const S = await import('/editor/src/state.js');
  const f = S.computeChanges().find((c) => c.path.endsWith('/trafic.json'));
  return { changes: S.computeChanges().map((c) => `${c.kind}:${c.path.split('/').slice(3).join('/')}`), errors: S.collectProblems().errors, warnings: S.collectProblems().warnings, trafic: f?.text ?? null, original: S.state.work?.traficText ?? null };
});
const groups = () => page.locator('.group-card');
const tab = (name) => page.click(`button[role=tab]:has-text("${name}")`);

await page.waitForSelector('.tiles');
await page.click('.tile:has-text("France")');
await page.locator('.tile', { has: page.locator('.name', { hasText: /^star$/ }) }).click();
await page.waitForSelector('table tbody tr');
await tab('Alerts');
await page.waitForSelector('.group-card');
const nGroups = await groups().count();
ok('the groups of the network are listed', nGroups >= 2, `${nGroups} groups`);
ok('and nothing changed yet', (await model()).changes.length === 0);
await page.screenshot({ path: out + '/alerts.png' });

// one line renamed: one line of the file differs
await page.locator('.group-card').first().locator('input[aria-label="Line name"]').first().fill('Renamed by the test');
let m = await model();
const diff = m.trafic.split('\n').filter((l, i) => l !== m.original.split('\n')[i]);
ok('renaming a line changes one line of trafic.json', m.changes.join() === 'modified:trafic.json' && diff.length === 1, diff.join('|'));

// add a line with an image
const first = groups().first();
const before = await first.locator('tbody tr').count();
await first.locator('button:has-text("Add a line")').click();
let row = first.locator('tbody tr').last();
m = await model();
ok('an empty line is refused by the checks', m.errors.some((e) => e.includes('lineName is required')) && m.errors.some((e) => e.includes('a logo is required')), m.errors.join(' | '));
await row.locator('input[aria-label="lineId"]').fill('TEST-1');
await row.locator('input[aria-label="Line name"]').fill('Test line');
await row.locator('.logo-field').first().locator('input[type=file]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
await row.locator('.logo-field .hint', { hasText: 'new image' }).first().waitFor();
m = await model();
ok('with a name and an image it is valid, and the image is sent', m.errors.length === 0 && m.changes.some((c) => c.startsWith('added:') && c.endsWith('.png')), JSON.stringify(m.errors));
ok('the group has one more line', await first.locator('tbody tr').count() === before + 1);

// colour badge, off, dark logo path
await row.locator('button:has-text("Use a colour badge")').click();
await row.locator('input[aria-label="Badge text"]').fill('T1');
await row.locator('input[aria-label="Badge colour"]').fill('#ff0000');
await row.locator('input[aria-label="Disabled"]').check();
m = await model();
const line = JSON.parse(m.trafic).lines[0].at(-1);
ok('a colour badge is stored as hex without #', line.lineLogo.textDisplay === 'T1' && line.lineLogo.color === 'ff0000' && /^[0-9a-f]{6}$/i.test(line.lineLogo.textColor), JSON.stringify(line));
ok('disabled is stored', line.isDisabled === true);
ok('the unused image is not sent any more', !m.changes.some((c) => c.endsWith('.png')) && m.errors.length === 0, m.changes.join());

// move to the other group, then delete
await row.locator('select[aria-label="Move to another group"]').selectOption({ index: 1 });
const moved = await groups().nth(1).locator('tbody tr').last().locator('input[aria-label="lineId"]').inputValue();
ok('a line can be moved to another group', moved === 'TEST-1');
await groups().nth(1).locator('tbody tr').last().locator('button[aria-label="Delete the line"]').click();
m = await model();
ok('deleting it leaves only the rename', JSON.parse(m.trafic).lines.flat().every((i) => i.lineId !== 'TEST-1'));

// a new group with a translated title
await page.selectOption('select[aria-label="Mode of the new group"]', 'ferry');
await page.click('button:has-text("Add a group")');
const last = groups().last();
await last.locator('input[aria-label="Group title"]').fill('Boats');
await last.locator('summary:has-text("Translations")').click();
await last.locator('button:has-text("Add a language")').click();
await last.locator('input[aria-label="Translation"]').fill('Bateaux');
m = await model();
const header = JSON.parse(m.trafic).lines.at(-1)[0];
ok('a group with a title in two languages', header.transportLogo.endsWith('ferry_white.png') && header.title.en === 'Boats' && header.title.fr === 'Bateaux', JSON.stringify(header));
ok('an empty group is valid', m.errors.length === 0, JSON.stringify(m.errors));
await page.screenshot({ path: out + '/alerts-edited.png' });

// filter
await page.fill('input[aria-label="Filter the lines"]', 'Renamed by the test');
ok('the filter keeps the matching lines', await page.locator('.group-card tbody tr').count() === 1);
await page.fill('input[aria-label="Filter the lines"]', '');

// the Shapes tab sees the lines of the groups
await tab('Shapes');
await page.waitForSelector('.list-summary');
ok('the Shapes tab lists the lines of the groups', (await page.locator('.list-summary').innerText()).includes('without a path'));

// a new network gets its own alerts page, groups and shapes
await tab('Browse');
await page.click('.tile:has-text("France")');
await page.click('.tile.add:has-text("New network")');
await page.fill('input[aria-label="New network folder"]', 'brandnew');
await page.click('button:has-text("Create network")');
await tab('Browse');
await page.fill('input[aria-label="Transitous feed"]', 'fr-test');
await page.click('button:has-text("Add feed")');
await tab('Alerts');
ok('the network is not on the alerts page yet', await page.locator('button:has-text("Add it to the alerts page")').count() === 1);
await page.click('button:has-text("Add it to the alerts page")');
await page.click('button:has-text("Add a group")');
await page.locator('.group-card button:has-text("Add a line")').click();
await page.locator('.group-card input[aria-label="lineId"]').fill('N-1');
await page.locator('.group-card input[aria-label="Line name"]').fill('New line');
await page.locator('.group-card .logo-field input[type=file]').first().setInputFiles({ name: 'n.png', mimeType: 'image/png', buffer: PNG });
await tab('Shapes');
await page.waitForSelector('.list-summary');
ok('shapes are available for a new network once it has lines', (await page.locator('.list-summary').innerText()).includes('1 line(s) of trafic.json without a path'), await page.locator('.list-summary').innerText());
const created = await page.evaluate(async () => {
  const S = await import('/editor/src/state.js');
  const c = S.computeChanges().find((x) => x.path === 'logo/fr/brandnew/trafic.json');
  return c ? JSON.parse(c.text) : null;
});
ok('trafic.json of the new network carries the groups', created && created.lines.length === 1 && created.lines[0][1].lineId === 'N-1' && created.companyId === 'fr-brandnew', JSON.stringify(created)?.slice(0, 200));

const real = t.errors.filter((e) => !/frame-ancestors/.test(e));
ok('no console error', real.length === 0, JSON.stringify(real) + JSON.stringify([...new Set(t.log.failed)].slice(0, 4)));
await t.close();
