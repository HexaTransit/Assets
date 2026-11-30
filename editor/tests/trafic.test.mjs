import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { readHeader, patchTrafic } from '../src/network-file.js';
import {
  state, indexRepository, openNetwork, loadTrafic, loadShapes, computeChanges, collectProblems,
} from '../src/state.js';
import { parseShapesFile } from '../src/shapes.js';

const lf = (s) => s.replace(/\r\n/g, '\n');
const STAR = 'logo/fr/star/trafic.json';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0]);

test('readHeader: current values, empty string when absent', { skip: !existsSync(STAR) }, () => {
  const h = readHeader(lf(readFileSync(STAR, 'utf8')), 'fr-star');
  assert.equal(h.companyName, 'STAR');
  assert.equal(h.city, 'Rennes');
  assert.equal(h.companyLogo, 'star.png');
  assert.equal(h.shapes, '');
});

test('changing the logo changes exactly one line of the real file', { skip: !existsSync(STAR) }, () => {
  const text = lf(readFileSync(STAR, 'utf8'));
  const out = patchTrafic(text, { companyLogo: 'star-new.png' }, 'fr-star');
  assert.equal(out.changed, true);
  assert.equal(out.reformatted, false);
  const before = text.split('\n');
  const after = out.text.split('\n');
  assert.equal(after.length, before.length);
  const diff = after.map((l, i) => [before[i], l]).filter(([a, b]) => a !== b);
  assert.deepEqual(diff, [['    "companyLogo": "star.png",', '    "companyLogo": "star-new.png",']]);
});

test('adding and removing header keys keeps the usual order', () => {
  const text = '{\n  "companyId": "fr-x",\n  "companyLogo": "x.png",\n  "lines": []\n}\n';
  const added = patchTrafic(text, { companyName: 'X', city: 'Town', gtfsRTUrl: 'https://rt', shapes: 'shapes.geojson' }, 'fr-x');
  assert.deepEqual(Object.keys(JSON.parse(added.text)), ['companyId', 'companyName', 'city', 'companyLogo', 'gtfsRTUrl', 'shapes', 'lines']);
  const removed = patchTrafic(added.text, { gtfsRTUrl: '', city: '' }, 'fr-x');
  assert.deepEqual(Object.keys(JSON.parse(removed.text)), ['companyId', 'companyName', 'companyLogo', 'shapes', 'lines']);
  assert.equal(patchTrafic(text, { companyLogo: 'x.png' }, 'fr-x').changed, false);
});

test('a file with several networks: the entry of the network, or an error', () => {
  const text = JSON.stringify([{ companyId: 'a-1', companyLogo: 'a.png', lines: [] }, { companyId: 'b-2', companyLogo: 'b.png', lines: [] }], null, 2);
  const ok = patchTrafic(text, { companyLogo: 'new.png' }, 'b-2');
  assert.deepEqual(JSON.parse(ok.text).map((e) => e.companyLogo), ['a.png', 'new.png']);
  assert.ok(patchTrafic(text, { companyLogo: 'new.png' }, 'c-3').error);
});

test('every real trafic.json can be patched without changing anything else', () => {
  let n = 0;
  for (const c of existsSync('logo') ? readdirSync('logo') : []) {
    for (const net of existsSync(join('logo', c)) ? readdirSync(join('logo', c)) : []) {
      const file = join('logo', c, net, 'trafic.json');
      if (!existsSync(file)) continue;
      const text = lf(readFileSync(file, 'utf8'));
      const header = readHeader(text, `${c}-${net}`);
      assert.ok(header, file);
      const out = patchTrafic(text, { companyLogo: `${header.companyLogo}x` }, `${c}-${net}`);
      assert.equal(out.reformatted, false, `${file} would be reformatted`);
      assert.equal(out.text.replace(`${header.companyLogo}x`, header.companyLogo), text, file);
      n++;
    }
  }
  assert.ok(n > 0);
});

function fakeRepo(files) {
  indexRepository(new Set(Object.keys(files)));
  state.drafts = new Map(); state.work = null; state.uploads = new Map();
  state.newCountries = new Map(); state.deletedNetworks = new Set(); state.deletedCountries = new Set();
  return { readText: async (p) => files[p] ?? null };
}

test('editing the logo of an existing network: trafic.json and the new image', { skip: !existsSync(STAR) }, async () => {
  const gh = fakeRepo({
    'logo/fr/country.json': '{}', 'logo/fr/star/lines_picto.csv': 'agency_id;line_id;lineName;logoPath;type;isPriority;darkMode\n',
    'logo/fr/star/star.png': 'x', [STAR]: lf(readFileSync(STAR, 'utf8')),
  });
  await openNetwork(gh, 'fr', 'star');
  assert.equal(state.work.traficText, undefined, 'loaded on demand');
  await loadTrafic(gh);
  assert.equal(state.trafic.companyLogo, 'star.png');
  assert.deepEqual(computeChanges(), []);

  state.trafic.companyLogo = 'star-2.png';
  assert.ok(collectProblems().errors.some((e) => e.includes('network logo not found')));
  state.uploads.set('logo/fr/star/star-2.png', { bytes: PNG, ext: 'png' });
  assert.deepEqual(collectProblems().errors, []);
  const changes = computeChanges();
  assert.deepEqual(changes.map((c) => [c.path, c.kind]), [[STAR, 'modified'], ['logo/fr/star/star-2.png', 'added']]);
  assert.match(changes[0].text, /"companyLogo": "star-2\.png"/);
});

test('logo and line paths: one single trafic.json change that has both', { skip: !existsSync(STAR) }, async () => {
  const gh = fakeRepo({
    'logo/fr/country.json': '{}', 'logo/fr/star/lines_picto.csv': 'agency_id;line_id;lineName;logoPath;type;isPriority;darkMode\n',
    'logo/fr/star/star.png': 'x', 'logo/fr/star/star-2.png': 'x', [STAR]: lf(readFileSync(STAR, 'utf8')),
  });
  await openNetwork(gh, 'fr', 'star');
  await loadShapes(gh); // also loads trafic.json
  state.trafic.companyLogo = 'star-2.png';
  const id = [...state.shapes.ids.keys()][0];
  state.shapes.features = parseShapesFile(`{"type": "FeatureCollection", "features": [\n{"type":"Feature","properties":{"lineId":${JSON.stringify(id)}},"geometry":{"type":"MultiLineString","coordinates":[[[-1.7,48.1],[-1.6,48.2]]]}}\n]}\n`);
  const changes = computeChanges().filter((c) => c.path === STAR);
  assert.equal(changes.length, 1);
  assert.match(changes[0].text, /"companyLogo": "star-2\.png"/);
  assert.match(changes[0].text, /"shapes": "shapes\.geojson"/);
  assert.deepEqual(collectProblems().errors, []);
});

test('a network without trafic.json can get one (identity and logo)', async () => {
  const gh = fakeRepo({ 'logo/fr/country.json': '{}', 'logo/fr/y/lines_picto.csv': 'agency_id;line_id;lineName;logoPath;type;isPriority;darkMode\n' });
  await openNetwork(gh, 'fr', 'y');
  await loadTrafic(gh);
  assert.equal(state.work.traficText, null);
  state.trafic = { companyName: 'Y', city: 'Town', companyLogo: 'y.png', gtfsRTUrl: '' };
  state.uploads.set('logo/fr/y/y.png', { bytes: PNG, ext: 'png' });
  const changes = computeChanges();
  assert.deepEqual(changes.map((c) => [c.path, c.kind]).sort(), [['logo/fr/y/trafic.json', 'added'], ['logo/fr/y/y.png', 'added']]);
  assert.equal(JSON.parse(changes.find((c) => c.path.endsWith('trafic.json')).text).companyId, 'fr-y');
});
