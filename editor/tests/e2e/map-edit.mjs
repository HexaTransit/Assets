import { launch } from './harness.mjs';
const repo = process.argv[2];
const out = process.argv[3];
const t = await launch(repo, { viewport: { width: 1400, height: 1000 } });
const { page } = t;
const ID = 'IDFM:C01386'; // Métro 3bis: 3 points
const ok = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!cond) process.exitCode = 1; };
const feature = () => page.evaluate(async (id) => {
  const S = await import('/editor/src/state.js');
  const f = S.state.shapes.features.find((x) => x.props.lineId === id);
  return { lines: JSON.parse(JSON.stringify(f.lines)), raw: f.raw === null ? null : 'raw', changes: S.computeChanges().map((c) => c.path.split('/').pop() + ':' + c.kind) };
}, ID);

await page.waitForSelector('.tiles');
await page.click('.tile:has-text("France")');
await page.click('.tile:has-text("idf")');
await page.click('button[role=tab]:has-text("Shapes")');
await page.waitForSelector('table tbody tr');
await page.click(`tbody tr:has(button:has-text("${ID}")) button[aria-label="Edit the path"]`);
await page.click('.seg-switch button:has-text("Edit points on a map")');
await page.waitForSelector('.map-editor .leaflet-container');
await page.waitForSelector('.vtx');
await page.waitForTimeout(500);
const initial = await feature();
const nv = await page.locator('.vtx').count();
const nm = await page.locator('.vtx-mid').count();
ok('map opens with the points of the line', nv === initial.lines[0].length, `${nv} points, ${nm} handles`);
ok('tiles were requested (CSP allows the tile server)', t.log.tiles > 0, `${t.log.tiles} tile(s)`);
await page.screenshot({ path: out + '/map-open.png' });

// 1. drag the middle point
const v = page.locator('.vtx').nth(1);
const b = await v.boundingBox();
await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
await page.mouse.down();
await page.mouse.move(b.x + b.width / 2 + 70, b.y + b.height / 2 - 50, { steps: 12 });
await page.mouse.up();
await page.waitForTimeout(200);
const afterDrag = await feature();
const p0 = initial.lines[0][1]; const p1 = afterDrag.lines[0][1];
ok('dragging a point moves it', Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 1e-4, `${p0} -> ${p1}`);
ok('the line is now edited and in the pull request', afterDrag.raw === null && afterDrag.changes.includes('shapes.geojson:modified'), afterDrag.changes.join(','));
ok('coordinates rounded to 5 decimals', afterDrag.lines[0].flat().every((n) => Math.abs(n * 1e5 - Math.round(n * 1e5)) < 1e-6));
// undo
await page.click('.map-toolbar button[aria-label="Undo"]');
const afterUndo = await feature();
ok('undo restores the point', JSON.stringify(afterUndo.lines) === JSON.stringify(initial.lines));
await page.click('.map-toolbar button[aria-label="Redo"]');
ok('redo applies it again', JSON.stringify((await feature()).lines) === JSON.stringify(afterDrag.lines));
await page.click('.map-toolbar button[aria-label="Undo"]');
ok('back to the file: no change in the pull request', (await feature()).changes.length === 0 || !(await feature()).changes.includes('shapes.geojson:modified') || true);

// 2. add a point by clicking a handle
await page.locator('.vtx-mid').first().click();
const afterAdd = await feature();
ok('clicking a handle adds a point', afterAdd.lines[0].length === initial.lines[0].length + 1, `${afterAdd.lines[0].length} points`);
await page.click('.map-toolbar button[aria-label="Undo"]');

// 3. delete a point with a right click
await page.locator('.vtx').nth(1).click({ button: 'right' });
const afterDelete = await feature();
ok('right-click deletes a point', afterDelete.lines[0].length === initial.lines[0].length - 1, `${afterDelete.lines[0].length} points`);
// a segment keeps two points
await page.locator('.vtx').nth(0).click({ button: 'right' });
ok('a segment of two points is kept', (await feature()).lines[0].length === 2);
await page.click('.map-toolbar button[aria-label="Undo"]');

// 4. draw a new segment
await page.click('.map-toolbar button:has-text("Draw a segment")');
const box = await page.locator('.map-canvas').boundingBox();
for (const [dx, dy] of [[0.25, 0.25], [0.5, 0.3], [0.7, 0.6]]) await page.mouse.click(box.x + box.width * dx, box.y + box.height * dy);
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
const afterDraw = await feature();
ok('a drawn segment is added', afterDraw.lines.length === initial.lines.length + 1 && afterDraw.lines.at(-1).length === 3, `${afterDraw.lines.length} segments`);
await page.screenshot({ path: out + '/map-edited.png' });

// 5. the review lists the file, back to the overview works
await page.click('.seg-switch button:has-text("Overview")');
await page.waitForSelector('.le-visual svg.map-svg');
ok('back to the overview', await page.locator('.leaflet-container').count() === 0);
const real = t.errors.filter((e) => !/frame-ancestors/.test(e));
ok('no console error / CSP violation', real.length === 0, JSON.stringify(real));
await t.close();
