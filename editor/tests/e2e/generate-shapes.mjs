// Generation of the line paths from the GTFS (Shapes tab) in a real Chrome: through the server relay
// (gtfs_shapes.php, answered here), then from a GTFS archive chosen by hand when the relay fails.
// node generate-shapes.mjs <path of the repository> <folder for the screenshots>
import zlib from 'node:zlib';
import { join } from 'node:path';
import { launch } from './harness.mjs';

const repo = process.argv[2];
const out = process.argv[3];
const t = await launch(repo, { viewport: { width: 1440, height: 1000 } });
const { page } = t;
const ok = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!cond) process.exitCode = 1; };
const model = () => page.evaluate(async () => {
  const S = await import('/editor/src/state.js');
  const f = (id) => S.state.shapes.features.find((x) => x.props.lineId === id);
  return {
    tram: f('TCAR:90') && { lines: f('TCAR:90').lines, color: f('TCAR:90').props.color },
    ferry: f('TCAR:99') && { lines: f('TCAR:99').lines },
    bus: !!f('TCAR:10') && f('TCAR:10').raw === null,
  t5: !!f('TCAR:95'),
    changes: S.computeChanges().map((c) => `${c.path.split('/').pop()}:${c.kind}`),
    errors: S.collectProblems().errors,
  };
});

/** A zip archive (deflate) of {name: text}. */
function makeZip(files) {
  const locals = []; const centrals = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = zlib.deflateRawSync(Buffer.from(text));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(Buffer.byteLength(text), 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(Buffer.byteLength(text), 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data); centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const tramPath = [[1.09, 49.44], [1.095, 49.441], [1.1, 49.44]];
let relay = 'ok';
let asked = null;
await page.route('**/gtfs_shapes.php', async (route) => {
  asked = JSON.parse(route.request().postData());
  if (relay === 'ok') {
    const routes = asked.routes.length === 1 && asked.routes[0] === 'TCAR:95'
      ? { 'TCAR:95': { color: null, shapes: [[[1.09, 49.44], [1.1, 49.44]]] } }
      : {
        // the tram twice (both directions): one path once merged
        'TCAR:90': { color: '#e2001a', shapes: [tramPath, [...tramPath].reverse()] },
      };
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ v: 1, feed: asked.feed, url: 'https://example.org/gtfs.zip', hasShapes: true, routes }),
    });
  }
  return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'téléchargement du GTFS impossible (HTTP 503)', url: 'https://example.org/gtfs.zip' }) });
});

await page.waitForSelector('.tiles');
await page.click('.tile:has-text("France")');
await page.click('.tile:has-text("astuce")');
await page.click('button[role=tab]:has-text("Shapes")');
await page.waitForSelector('summary:has-text("Generate the paths from the GTFS")');
await page.click('summary:has-text("Generate the paths from the GTFS")');

const modes = await page.locator('label.field-inline:has(input[type=checkbox])').allInnerTexts();
ok('the network has paths: only they are redrawn, the modes are for the lines without a path',
  await page.locator('label:has-text("Also draw the lines without a path") input').isChecked() === false
  && await page.locator('label:has-text("bus (") input').isDisabled(), modes.join(' | '));

// 1. Through the relay: the 7 lines that have a path
await page.click('button:has-text("Generate from the Transitous feed")');
await page.waitForSelector('text=Paths found for 1 of 7 line(s).');
ok('the relay is asked for the feed of transitous.json and the lines that have a path',
  asked?.feed?.startsWith('fr-') && asked.routes.length === 7 && asked.routes.includes('TCAR:95') && !asked.routes.includes('TCAR:10'), JSON.stringify(asked));
ok('nothing changes before Apply', (await model()).changes.length === 0);
await page.screenshot({ path: join(out, 'generate-found.png'), fullPage: false });
await page.click('button:has-text("Replace 1 line path(s)")');
await page.waitForSelector('text=1 line path(s) generated');
let m = await model();
ok('the tram gets one merged, simplified path and the GTFS colour',
  JSON.stringify(m.tram?.lines) === JSON.stringify([[[1.09, 49.44], [1.095, 49.441], [1.1, 49.44]]]) && m.tram.color === '#E2001A', JSON.stringify(m.tram));
ok('shapes.geojson is in the pull request, without error', m.changes.some((c) => c.startsWith('shapes.geojson')) && !m.errors.length, `${m.changes} ${m.errors}`);
ok('the generated line is shown as edited in the list', await page.locator('tbody tr:has(button:has-text("TCAR:90")) .pill.edited').count() === 1);

// A line removed from the paths is not drawn again
await page.click('tbody tr:has(button:has-text("TCAR:95")) button[aria-label="Delete the path"]');
await page.click('button:has-text("Generate from the Transitous feed")');
await page.waitForSelector('text=Paths found for 1 of 6 line(s).');
ok('a removed line is not asked again', asked.routes.length === 6 && !asked.routes.includes('TCAR:95'), JSON.stringify(asked.routes));
await page.click('button:has-text("Cancel")');

// 2. The relay fails: a GTFS chosen by hand, read in the browser (buses ticked this time)
relay = 'fail';
const missing = page.locator('details.missing').filter({ hasText: 'TCAR:95' });
await missing.locator('summary').click();
const missingLine = missing.locator('li').filter({ hasText: 'TCAR:95' });
const generateMissing = missingLine.locator('button[title="Generate from GTFS"]');
await generateMissing.locator('svg').evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
await page.waitForFunction(() => [...document.querySelectorAll('details.missing button[title="Generate from GTFS"]')]
  .some((button) => button.closest('li').querySelector('.missing-status')?.textContent.includes('No shape found for this line in any of the feeds')));
ok('single-line errors are shown beside the line after clicking the download icon',
  (await missingLine.locator('.missing-status').textContent()).includes('No shape found'));
relay = 'ok';
await generateMissing.locator('svg').evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
await page.waitForFunction(async () => {
  const S = await import('/editor/src/state.js');
  return S.state.shapes.features.some((x) => x.props.lineId === 'TCAR:95');
});
ok('single-line generation fetches the configured relay and adds the path',
  (await model()).t5 && asked.routes.length === 1 && asked.routes[0] === 'TCAR:95');
await page.locator('tbody tr:has(button:has-text("TCAR:95")) button[aria-label="Delete the path"]').click();
relay = 'fail';
await page.locator('label:has-text("Also draw the lines without a path") input').check();
await page.locator('label:has-text("bus (") input').check();
await page.click('button:has-text("Generate from the Transitous feed")');
await page.waitForSelector('.card.warn:has-text("téléchargement du GTFS impossible")');
ok('the failure links to the GTFS to download', await page.locator('.card.warn a[href="https://example.org/gtfs.zip"]').count() === 1);
const zip = makeZip({
  'routes.txt': 'route_id,route_short_name,route_color\nTCAR:99,F,0055A4\nTCAR:10,10,\n',
  'trips.txt': 'route_id,service_id,trip_id,shape_id\nTCAR:99,s,1,f1\nTCAR:10,s,2,b1\n',
  'shapes.txt': 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nf1,49.43,1.05,1\nf1,49.435,1.06,2\nb1,49.45,1.1,1\nb1,49.46,1.11,2\n',
});
await page.locator('.card.warn input[type=file]').setInputFiles({ name: 'gtfs.zip', mimeType: 'application/zip', buffer: zip });
await page.waitForSelector('text=/Paths found for 2 of \\d+ line\\(s\\)\\./');
await page.click('button:has-text("Replace 2 line path(s)")');
await page.waitForSelector('text=2 line path(s) generated');
m = await model();
ok('the ferry and bus 10 come from the archive', JSON.stringify(m.ferry?.lines) === JSON.stringify([[[1.05, 49.43], [1.06, 49.435]]]) && m.bus, JSON.stringify(m.ferry));
ok('the tram generated before keeps its path', m.tram?.lines.length === 1);
ok('the removed line, missing from the archive, stays out', !m.t5);
await page.screenshot({ path: join(out, 'generate-applied.png'), fullPage: false });

const errors = t.errors.filter((e) => !e.includes('502')); // the failure of the relay, on purpose
ok('no error in the page', !errors.length, errors.join(' | '));
await t.close();
