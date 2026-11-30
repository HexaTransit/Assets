import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCsv } from '../src/csv.js';
import { state, indexRepository, createNetwork, computeChanges, collectProblems } from '../src/state.js';

const CSV = 'agency_id;line_id;lineName;logoPath;type;isPriority;darkMode\nfr-x;1;A;metro/A.png;SUBWAY;0;0\n';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0]);

function openExisting() {
  indexRepository(new Set([
    'logo/fr/country.json', 'logo/fr/x/lines_picto.csv', 'logo/fr/x/transitous.json', 'logo/fr/x/metro/A.png',
  ]));
  state.net = { country: 'fr', folder: 'x', id: 'fr-x', isNew: false };
  state.original = { csv: CSV, rules: null, transitous: '{"feeds":["fr-x"]}\n' };
  state.csv = parseCsv(CSV);
  state.rules = {};
  state.feeds = ['fr-x'];
  state.trafic = null;
  state.uploads = new Map();
}

test('nothing is sent when nothing changed', () => {
  openExisting();
  assert.deepEqual(computeChanges(), []);
  assert.deepEqual(collectProblems().errors, []);
});

test('a new line changes only lines_picto.csv, and the new image is sent', () => {
  openExisting();
  state.csv.rows.push({ fields: ['fr-x', '2', 'B', 'metro/B.png', 'SUBWAY', '0', '0'], raw: null });
  assert.ok(collectProblems().errors.some((e) => e.includes('logo not found')), 'image missing');
  state.uploads.set('logo/fr/x/metro/B.png', { bytes: PNG, ext: 'png' });
  const changes = computeChanges();
  assert.deepEqual(changes.map((c) => [c.path, c.kind]), [
    ['logo/fr/x/lines_picto.csv', 'modified'],
    ['logo/fr/x/metro/B.png', 'added'],
  ]);
  assert.ok(changes[0].text.includes('\nfr-x;1;A;metro/A.png;SUBWAY;0;0\n'), 'existing row untouched');
  assert.deepEqual(collectProblems().errors, []);
});

test('an uploaded image that is not referenced is not sent', () => {
  openExisting();
  state.uploads.set('logo/fr/x/metro/Z.png', { bytes: PNG, ext: 'png' });
  assert.deepEqual(computeChanges(), []);
  assert.ok(collectProblems().warnings.some((w) => w.includes('not used')));
});

test('rules: written only when they change, removed when emptied', () => {
  openExisting();
  state.rules = { brands: [{ match: '^A', name: 'A' }], copiedLines: [] };
  let changes = computeChanges();
  assert.equal(changes.length, 1);
  assert.equal(changes[0].path, 'logo/fr/x/rules.json');
  assert.equal(changes[0].text, '{\n  "brands": [\n    {\n      "match": "^A",\n      "name": "A"\n    }\n  ]\n}\n');

  state.original.rules = '{"brands":[{"match":"^A","name":"A"}]}';
  assert.deepEqual(computeChanges(), [], 'same content, other formatting: no change');
  state.rules = {};
  changes = computeChanges();
  assert.deepEqual(changes.map((c) => [c.kind, c.remove]), [['removed', true]]);
});

test('new network: folder, feeds, optional alerts file', () => {
  indexRepository(new Set(['logo/fr/country.json', 'logo/fr/x/lines_picto.csv']));
  createNetwork('fr', 'new-net');
  assert.ok(collectProblems().errors.some((e) => e.includes('at least one Transitous feed')));
  state.feeds = ['fr-new'];
  state.csv.rows.push({ fields: ['fr-new-net', '9', 'N', 'bus/N.png', 'BUS', '0', '0'], raw: null });
  state.uploads.set('logo/fr/new-net/bus/N.png', { bytes: PNG, ext: 'png' });
  state.trafic = { companyName: 'New', city: 'Town', companyLogo: 'new.png', gtfsRTUrl: '' };
  state.uploads.set('logo/fr/new-net/new.png', { bytes: PNG, ext: 'png' });
  assert.deepEqual(collectProblems().errors, []);
  const paths = computeChanges().map((c) => c.path).sort();
  assert.deepEqual(paths, [
    'logo/fr/new-net/bus/N.png', 'logo/fr/new-net/lines_picto.csv', 'logo/fr/new-net/new.png',
    'logo/fr/new-net/trafic.json', 'logo/fr/new-net/transitous.json',
  ]);
  const trafic = computeChanges().find((c) => c.path.endsWith('trafic.json'));
  assert.equal(JSON.parse(trafic.text).companyId, 'fr-new-net');
});
