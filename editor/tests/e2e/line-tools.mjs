// The tools of the line editor (segments, revert, paste, simplify, add a path, filter) in a real Chrome.
// node line-tools.mjs <path of the repository> <folder for the screenshots>
import { launch } from './harness.mjs';

const repo = process.argv[2];
const out = process.argv[3];
const t = await launch(repo, { viewport: { width: 1440, height: 1000 } });
const { page } = t;
const ok = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!cond) process.exitCode = 1; };
const model = () => page.evaluate(async () => {
  const S = await import('/editor/src/state.js');
  return {
    features: S.state.shapes.features.length,
    changes: S.computeChanges().map((c) => `${c.path.split('/').pop()}:${c.kind}`),
    errors: S.collectProblems().errors,
  };
});
const geo = (n = 200) => JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: Array.from({ length: n }, (_, i) => [2.3 + i * 0.001, 48.85 + Math.sin(i / 20) * 0.00005]) } });

await page.waitForSelector('.tiles');
await page.click('.tile:has-text("France")');
await page.click('.tile:has-text("idf")');
await page.click('button[role=tab]:has-text("Shapes")');
await page.waitForSelector('table tbody tr');
const rows = await page.locator('tbody tr').count();

// filter
await page.fill('input[aria-label="Filter the lines"]', 'Métro 3');
const filtered = await page.locator('tbody tr').count();
ok('the filter narrows the list', filtered > 0 && filtered < rows, `${filtered} of ${rows}`);
await page.fill('input[aria-label="Filter the lines"]', '');

// segments of RER A
await page.click('tbody tr:has(button:has-text("IDFM:C01742")) button[aria-label="Edit the path"]');
ok('four segment chips', await page.locator('.chip-seg').count() === 4);
ok('not edited yet', (await model()).changes.length === 0 && await page.locator('.le-head .pill.edited').count() === 0);
await page.click('.chip-seg:nth-child(2) .chip-x');
const afterRemove = await model();
ok('removing a segment: three chips, edited, in the pull request',
  await page.locator('.chip-seg').count() === 3 && await page.locator('.le-head .pill.edited').count() === 1 && afterRemove.changes.includes('shapes.geojson:modified'));
await page.click('button:has-text("Revert this line")');
const afterRevert = await model();
ok('revert: four chips, no "edited", nothing in the pull request',
  await page.locator('.chip-seg').count() === 4 && await page.locator('.le-head .pill.edited').count() === 0 && afterRevert.changes.length === 0);
ok('the action bar agrees', (await page.locator('.actionbar .status').innerText()).includes('No change yet'));

// replace by pasted GeoJSON, then simplify
await page.click('details:has-text("or paste GeoJSON") summary');
await page.fill('textarea[aria-label="GeoJSON for this line"]', geo(300));
await page.click('button:has-text("Replace with this")');
const status = await page.locator('.tool-status').innerText();
ok('paste and replace, simplified to 10 m', /Path replaced: 300 → \d+ points/.test(status), status);
await page.screenshot({ path: out + '/tools-after-replace.png' });
await page.click('button:has-text("Revert this line")');

// add a path to a line that has none
await page.click('.missing summary');
const addBtn = page.locator('.missing button:has-text("Add a path")').first();
await addBtn.click();
ok('a line without a path is offered an import', await page.locator('.le-head .pill.warn').innerText().then((t) => t.includes('no path yet')));
await page.click('details:has-text("or paste GeoJSON") summary');
await page.fill('textarea[aria-label="GeoJSON for this line"]', geo(50));
await page.click('button:has-text("Use this")');
const added = await model();
ok('the new path is created and valid', added.features === rows + 1 && added.changes.includes('shapes.geojson:modified') && added.errors.length === 0, JSON.stringify(added.errors));
await page.click('button:has-text("Remove its path")');
ok('removing the path of a new line leaves nothing', (await model()).changes.length === 0);

// map editor on a line without a path: draw the first segment
await page.click('.missing summary');
await page.locator('.missing button:has-text("Add a path")').first().click();
await page.click('.seg-switch button:has-text("Edit points on a map")');
await page.waitForSelector('.map-editor .leaflet-container');
await page.click('.map-toolbar button:has-text("Draw a segment")');
const box = await page.locator('.map-canvas').boundingBox();
for (const [dx, dy] of [[0.3, 0.3], [0.5, 0.5], [0.7, 0.4]]) await page.mouse.click(box.x + box.width * dx, box.y + box.height * dy);
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
const drawn = await model();
ok('a first segment can be drawn for a line without a path', drawn.features === rows + 1 && drawn.errors.length === 0, drawn.changes.join(','));
await page.screenshot({ path: out + '/tools-drawn.png' });

const real = t.errors.filter((e) => !/frame-ancestors/.test(e));
ok('no console error / CSP violation', real.length === 0, JSON.stringify(real));
await t.close();
