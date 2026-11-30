import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCsv } from '../src/csv.js';
import {
  state, indexRepository, newWork, createNetwork, computeChanges, collectProblems, summarize,
  deleteNetwork, restoreNetwork, deleteCountry, restoreCountry, addCountry, listCountries, listNetworks, hasFile,
} from '../src/state.js';

const CSV = 'agency_id;line_id;lineName;logoPath;type;isPriority;darkMode\nfr-x;1;A;metro/A.png;SUBWAY;0;0\n';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0]);
const TREE = [
  'logo/fr/country.json', 'logo/fr/flag.png', 'logo/fr/shape.svg',
  'logo/fr/x/lines_picto.csv', 'logo/fr/x/transitous.json', 'logo/fr/x/metro/A.png',
  'logo/fr/y/lines_picto.csv', 'logo/fr/y/transitous.json', 'logo/fr/y/bus/1.png',
  'logo/de/country.json', 'logo/de/flag.png', 'logo/de/shape.svg', 'logo/de/z/lines_picto.csv',
];

function reset() {
  indexRepository(new Set(TREE));
  state.drafts = new Map();
  state.work = null;
  state.uploads = new Map();
  state.newCountries = new Map();
  state.deletedNetworks = new Set();
  state.deletedCountries = new Set();
}

function openExisting() {
  reset();
  const w = newWork({ country: 'fr', folder: 'x', id: 'fr-x', isNew: false },
    { csv: CSV, rules: null, transitous: '{"feeds":["fr-x"]}\n' });
  w.csv = parseCsv(CSV);
  w.feeds = ['fr-x'];
  state.drafts.set('fr-x', w);
  state.work = w;
  return w;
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
  reset();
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

test('several networks edited in one session are all in the pull request', () => {
  openExisting();
  state.csv.rows[0].fields[2] = 'A bis'; state.csv.rows[0].raw = null;
  createNetwork('de', 'new-net');
  state.feeds = ['de-feed'];
  state.csv.rows.push({ fields: ['de-new-net', '1', 'N', 'bus/N.png', 'BUS', '0', '0'], raw: null });
  state.uploads.set('logo/de/new-net/bus/N.png', { bytes: PNG, ext: 'png' });
  const paths = computeChanges().map((c) => c.path);
  assert.ok(paths.includes('logo/fr/x/lines_picto.csv'));
  assert.ok(paths.includes('logo/de/new-net/lines_picto.csv'));
  const s = summarize();
  assert.deepEqual([s.networksUpdated, s.networksAdded], [['fr-x'], ['de-new-net']]);
});

test('deleting a network removes every file of its folder, and can be undone', () => {
  openExisting();
  state.csv.rows[0].fields[2] = 'edited'; state.csv.rows[0].raw = null;
  deleteNetwork('fr-x');
  assert.equal(state.work, null, 'the edited network is closed');
  let changes = computeChanges();
  assert.deepEqual(changes.map((c) => c.path).sort(), [
    'logo/fr/x/lines_picto.csv', 'logo/fr/x/metro/A.png', 'logo/fr/x/transitous.json']);
  assert.ok(changes.every((c) => c.remove && c.kind === 'removed'));
  assert.ok(collectProblems().warnings.some((w) => w.includes('network fr-x will be deleted with its 3 file(s)')));
  assert.equal(hasFile('logo/fr/x/metro/A.png'), false);
  assert.ok(listNetworks('fr').find((n) => n.id === 'fr-x').deleted);
  restoreNetwork('fr-x');
  changes = computeChanges();
  assert.deepEqual(changes, []);
  assert.equal(hasFile('logo/fr/x/metro/A.png'), true);
});

test('deleting a country removes all its files and networks', () => {
  reset();
  deleteCountry('de');
  assert.deepEqual(computeChanges().map((c) => c.path).sort(), [
    'logo/de/country.json', 'logo/de/flag.png', 'logo/de/shape.svg', 'logo/de/z/lines_picto.csv']);
  assert.ok(listCountries().find((c) => c.code === 'de').deleted);
  assert.ok(listNetworks('de').every((n) => n.deleted));
  restoreCountry('de');
  assert.deepEqual(computeChanges(), []);
});

test('new country: country.json, flag and outline, validated', () => {
  reset();
  const c = addCountry('it', { en: 'Italy', it: 'Italia' });
  let errors = collectProblems().errors.join('\n');
  assert.match(errors, /flag: a PNG image is required/);
  assert.match(errors, /outline: generate it/);
  c.flag = PNG;
  c.shape = '<svg viewBox="0 0 10 10"><path d="M0 0L1 1Z"/></svg>';
  assert.deepEqual(collectProblems().errors, []);
  const changes = computeChanges();
  assert.deepEqual(changes.map((x) => x.path), ['logo/it/country.json', 'logo/it/flag.png', 'logo/it/shape.svg']);
  assert.deepEqual(JSON.parse(changes[0].text), { code: 'it', flag: 'IT', name: { en: 'Italy', it: 'Italia' } });
  assert.deepEqual(listCountries().map((x) => x.code), ['de', 'fr', 'it']);
  addCountry('fr', { en: 'France' });
  assert.match(collectProblems().errors.join('\n'), /"fr" already exists/);
  deleteCountry('fr'); // the duplicate being created, not the real one
  assert.ok(!state.deletedCountries.has('fr'));
  deleteCountry('it');
  assert.deepEqual(listCountries().map((x) => x.code), ['de', 'fr']);
});

test('a network can be created in a country created in the same session', () => {
  reset();
  const c = addCountry('it', { en: 'Italy' });
  c.flag = PNG; c.shape = '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>';
  createNetwork('it', 'atm');
  state.feeds = ['it-atm'];
  state.csv.rows.push({ fields: ['it-atm', '1', 'M1', 'metro/1.png', 'SUBWAY', '0', '0'], raw: null });
  state.uploads.set('logo/it/atm/metro/1.png', { bytes: PNG, ext: 'png' });
  assert.deepEqual(collectProblems().errors, []);
  assert.equal(computeChanges().length, 3 + 3);
  assert.deepEqual(listNetworks('it').map((n) => n.id), ['it-atm']);
});

test('unchanged networks are not validated (legacy data never blocks a contribution)', () => {
  reset();
  const w = newWork({ country: 'fr', folder: 'y', id: 'fr-y', isNew: false }, { csv: null, rules: null, transitous: null });
  state.drafts.set('fr-y', w);
  state.work = w;
  assert.deepEqual(collectProblems().errors, []);
});

test('summary of the session', () => {
  openExisting();
  state.csv.rows[0].fields[2] = 'x'; state.csv.rows[0].raw = null;
  deleteNetwork('fr-y');
  deleteCountry('de');
  const s = summarize();
  assert.deepEqual(
    [s.networksUpdated, s.networksDeleted, s.countriesDeleted],
    [['fr-x'], ['fr-y'], ['de']]);
});

// ---- Drafts ----

import { snapshotState, restoreState, staleFiles } from '../src/state.js';

test('a snapshot gives the work back after a reload (structured clone, as IndexedDB does)', () => {
  const w = openExisting();
  state.baseShas = new Map([['logo/fr/x/lines_picto.csv', 'sha-1']]);
  state.csv.rows[0].fields[2] = 'renamed'; state.csv.rows[0].raw = null;
  state.csv.rows.push({ fields: ['fr-x', '2', 'B', 'metro/B.png', 'SUBWAY', '0', '0'], raw: null });
  state.uploads.set('logo/fr/x/metro/B.png', { bytes: PNG, ext: 'png', url: 'blob:never-stored' });
  const c = addCountry('it', { en: 'Italy' }); c.flag = PNG; c.shape = '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>';
  deleteNetwork('fr-y');
  const before = computeChanges().map((x) => [x.path, x.kind, x.text ?? x.bytes?.length]);
  const snap = structuredClone(snapshotState());
  assert.equal(snap.uploads[0][1].url, undefined, 'blob urls are not stored');

  reset(); // a new session
  assert.deepEqual(computeChanges(), []);
  assert.equal(restoreState(snap), true);
  assert.deepEqual(computeChanges().map((x) => [x.path, x.kind, x.text ?? x.bytes?.length]), before);
  assert.equal(state.work.net.id, w.net.id, 'the network being edited is open again');
  assert.equal(state.baseShas.get('logo/fr/x/lines_picto.csv'), 'sha-1');
});

test('a snapshot of another version, or none, is refused', () => {
  reset();
  assert.equal(restoreState(null), false);
  assert.equal(restoreState({ version: 99 }), false);
});

test('files that changed on the base branch since the draft are found', () => {
  openExisting();
  state.csv.rows[0].fields[2] = 'x'; state.csv.rows[0].raw = null;
  state.uploads.set('logo/fr/x/metro/B.png', { bytes: PNG, ext: 'png' });
  state.csv.rows.push({ fields: ['fr-x', '2', 'B', 'metro/B.png', 'SUBWAY', '0', '0'], raw: null });
  state.baseShas = new Map([['logo/fr/x/lines_picto.csv', 'old']]);
  assert.deepEqual(staleFiles(new Map([['logo/fr/x/lines_picto.csv', 'old']])), [], 'nothing changed');
  assert.deepEqual(staleFiles(new Map([['logo/fr/x/lines_picto.csv', 'new']])), ['logo/fr/x/lines_picto.csv']);
  assert.deepEqual(staleFiles(new Map([['logo/fr/x/lines_picto.csv', 'old'], ['logo/fr/x/metro/B.png', 'appeared']])), ['logo/fr/x/metro/B.png'],
    'a file added upstream meanwhile would be overwritten too');
});

// ---- Countries: edit ----

import { editCountry, renameNetwork, cancelRename } from '../src/state.js';

test('editing a country: country.json keeps its other keys and layout, flag and outline are replaced', () => {
  reset();
  state.countries.fr.info = { code: 'fr', flag: 'FR', name: { fr: 'France', en: 'France' } };
  state.countries.fr.text = '{\n  "code": "fr",\n  "flag": "FR",\n  "name": {\n    "fr": "France",\n    "en": "France"\n  }\n}\n';
  editCountry('fr', { names: { fr: 'France', en: 'France' } });
  assert.deepEqual(computeChanges(), [], 'same names, nothing else: no edit');
  assert.equal(state.countryEdits.size, 0);
  editCountry('fr', { names: { fr: 'France', en: 'France', de: 'Frankreich' }, flag: PNG, shape: '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>' });
  const changes = computeChanges();
  assert.deepEqual(changes.map((c) => [c.path, c.kind]), [['logo/fr/country.json', 'modified'], ['logo/fr/flag.png', 'modified'], ['logo/fr/shape.svg', 'modified']]);
  assert.equal(changes[0].text, '{\n  "code": "fr",\n  "flag": "FR",\n  "name": {\n    "fr": "France",\n    "en": "France",\n    "de": "Frankreich"\n  }\n}\n');
  assert.deepEqual(collectProblems().errors, []);
  assert.deepEqual(summarize().countriesEdited, ['fr']);
  assert.equal(listCountries().find((c) => c.code === 'fr').edited, true);
  editCountry('fr', { names: { fr: 'France' } });
  assert.match(collectProblems().errors.join('\n'), /English name is required/);
  deleteCountry('fr');
  assert.equal(state.countryEdits.size, 0, 'deleting the country drops its edits');
});

// ---- Networks: rename ----

function renameRepo() {
  reset();
  const files = {
    'logo/fr/x/lines_picto.csv': CSV, 'logo/fr/x/transitous.json': '{"feeds":["fr-x"]}\n',
    'logo/fr/x/trafic.json': '{\n  "companyId": "fr-x",\n  "companyLogo": "metro/A.png",\n  "lines": []\n}\n',
  };
  state.baseShas = new Map(TREE.map((p, i) => [p, `sha${i}`]));
  return { readText: async (p) => files[p] ?? null, shas: new Map(state.baseShas) };
}

test('rename a network: files move by blob id, ids follow, the old folder goes', async () => {
  const gh = renameRepo();
  assert.equal(await renameNetwork(gh, 'fr-x', 'xx'), null);
  assert.equal(state.net.id, 'fr-xx');
  const changes = computeChanges();
  const by = (p) => changes.find((c) => c.path === p);
  assert.match(by('logo/fr/xx/lines_picto.csv').text, /\nfr-xx;1;A;metro\/A\.png;SUBWAY;0;0\n/);
  assert.equal(JSON.parse(by('logo/fr/xx/trafic.json').text).companyId, 'fr-xx');
  assert.equal(by('logo/fr/xx/metro/A.png').fromSha, `sha${TREE.indexOf('logo/fr/x/metro/A.png')}`);
  assert.equal(by('logo/fr/xx/transitous.json').fromSha, `sha${TREE.indexOf('logo/fr/x/transitous.json')}`);
  for (const old of ['lines_picto.csv', 'transitous.json', 'metro/A.png']) assert.equal(by(`logo/fr/x/${old}`).remove, true);
  assert.ok(changes.filter((c) => !c.remove).every((c) => c.kind === 'added'));
  assert.deepEqual(collectProblems().errors, []);
  assert.deepEqual(summarize().networksRenamed, ['fr-x → fr-xx']);
  const nets = listNetworks('fr');
  assert.equal(nets.find((n) => n.id === 'fr-x').renamedTo, 'fr-xx');
  assert.ok(nets.some((n) => n.id === 'fr-xx'));
  assert.equal(hasFile('logo/fr/xx/metro/A.png'), true, 'logos are found through the old folder');
});

test('rename: an image uploaded before the rename follows it, refused names are explained', async () => {
  const gh = renameRepo();
  state.uploads.set('logo/fr/x/bus/N.png', { bytes: PNG, ext: 'png' });
  assert.match(await renameNetwork(gh, 'fr-x', 'Bad Name'), /lowercase/);
  assert.match(await renameNetwork(gh, 'fr-x', 'y'), /already exists/);
  assert.equal(await renameNetwork(gh, 'fr-x', 'xx'), null);
  assert.ok(state.uploads.has('logo/fr/xx/bus/N.png') && !state.uploads.has('logo/fr/x/bus/N.png'));
  assert.match(await renameNetwork(gh, 'fr-xx', 'zz'), /Only a network of the repository/);
});

test('rename: undo, and deleting a renamed network deletes the old folder', async () => {
  const gh = renameRepo();
  await renameNetwork(gh, 'fr-x', 'xx');
  state.uploads.set('logo/fr/xx/bus/N.png', { bytes: PNG, ext: 'png' });
  cancelRename('fr-xx');
  assert.deepEqual(computeChanges(), []);
  assert.ok(state.uploads.has('logo/fr/x/bus/N.png'));
  assert.equal(state.renames.size, 0);
  await renameNetwork(gh, 'fr-x', 'xx');
  deleteNetwork('fr-xx');
  assert.ok(state.deletedNetworks.has('fr-x') && state.renames.size === 0);
  assert.ok(computeChanges().every((c) => c.remove && c.path.startsWith('logo/fr/x/')));
});

test('a renamed network and its paths survive a snapshot', async () => {
  const gh = renameRepo();
  await renameNetwork(gh, 'fr-x', 'xx');
  const before = JSON.stringify(computeChanges().map((c) => [c.path, c.kind, c.fromSha ?? null, c.text ?? null]));
  const snap = structuredClone(snapshotState());
  reset();
  assert.equal(restoreState(snap), true);
  assert.equal(JSON.stringify(computeChanges().map((c) => [c.path, c.kind, c.fromSha ?? null, c.text ?? null])), before);
});

// ---- Alerts page: images of the groups ----

test('images added for the lines and groups of the alerts page are sent, the unused ones are not', () => {
  openExisting();
  state.traficText = '{"companyId":"fr-x","companyLogo":"metro/A.png","lines":[]}';
  state.trafic = { companyName: '', city: '', companyLogo: 'metro/A.png', gtfsRTUrl: '' };
  state.traficBase = { ...state.trafic };
  state.groups = [[{ transportLogo: 'assets/icons/transportMode/bus_white.png', logo: 'operators/op.png' },
    { lineId: 'B1', lineName: 'B1', lineLogo: 'bus/B1.png', lineLogoDark: 'bus/B1_dark.png' }]];
  state.groupsBase = [];
  for (const p of ['operators/op.png', 'bus/B1.png', 'bus/B1_dark.png', 'bus/unused.png']) state.uploads.set(`logo/fr/x/${p}`, { bytes: PNG, ext: 'png' });
  const paths = computeChanges().map((c) => c.path).sort();
  assert.deepEqual(paths, ['logo/fr/x/bus/B1.png', 'logo/fr/x/bus/B1_dark.png', 'logo/fr/x/operators/op.png', 'logo/fr/x/trafic.json']);
  assert.ok(collectProblems().warnings.some((w) => w.includes('bus/unused.png is uploaded but not used')));
  assert.deepEqual(collectProblems().errors, []);
  assert.equal(JSON.parse(computeChanges().find((c) => c.path.endsWith('trafic.json')).text).lines[0][1].lineId, 'B1');
});

test('a new network with an alerts page writes its groups and the declaration of its paths', () => {
  reset();
  createNetwork('fr', 'newnet');
  state.feeds = ['fr-new'];
  state.trafic = { companyName: 'N', city: '', companyLogo: 'n.png', gtfsRTUrl: '' };
  state.uploads.set('logo/fr/newnet/n.png', { bytes: PNG, ext: 'png' });
  state.groups = [[{ transportLogo: 'assets/icons/transportMode/bus_white.png' }, { lineId: 'N1', lineName: 'N1', lineLogo: { textDisplay: 'N1', color: 'ff0000', textColor: 'ffffff' } }]];
  state.shapes.loaded = true;
  state.shapes.features = [{ props: { lineId: 'N1' }, lines: [[[2, 48], [2.1, 48.1]]], raw: null, base: null }];
  const changes = computeChanges();
  const trafic = JSON.parse(changes.find((c) => c.path.endsWith('trafic.json')).text);
  assert.deepEqual(Object.keys(trafic), ['companyId', 'companyName', 'companyLogo', 'shapes', 'lines']);
  assert.ok(changes.some((c) => c.path === 'logo/fr/newnet/shapes.geojson'));
  assert.deepEqual(collectProblems().errors, []);
});
