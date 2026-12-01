import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { parseCsv, serializeCsv, newRow, touch } from '../src/csv.js';
import {
  validateRules, validateRows, validateNetwork, validateImage, logoRepoPath, safeFileName,
} from '../src/validate.js';

const has = () => true;
const none = () => false;

test('csv: untouched rows are written back unchanged, edited rows are re-serialised', () => {
  const text = 'agency_id;line_id;lineName;logoPath;type;isPriority;darkMode\r\nfr-x;1;"bus";a/b.png;"bus";0;0\r\nfr-x;2;B;a/c.png;BUS;1;0\r\n';
  const csv = parseCsv(text);
  assert.equal(serializeCsv(csv), text);
  csv.rows[1].fields[2] = 'B;2';
  touch(csv.rows[1]);
  assert.match(serializeCsv(csv), /"B;2"/);
  assert.match(serializeCsv(csv), /"bus"/, 'untouched legacy row keeps its text');
});

test('csv: new rows get the network id', () => {
  const csv = parseCsv('agency_id;line_id;lineName;logoPath;type;isPriority;darkMode\n');
  const row = newRow('fr-x');
  Object.assign(row.fields, ['fr-x', 'L1', 'Line 1', 'bus/1.png', 'BUS', '0', '0']);
  csv.rows.push(row);
  assert.equal(serializeCsv(csv).split('\n')[1], 'fr-x;L1;Line 1;bus/1.png;BUS;0;0');
});

test('rows: errors only on edited rows', () => {
  const legacy = { fields: ['wrong', '', '', '', 'x', '9', '9'], raw: 'legacy' };
  assert.deepEqual(validateRows([legacy], 'fr-x', 'logo/fr/x', none), []);
  const bad = { fields: ['fr-y', '', '', '', 'TRAINZ', '2', '0'], raw: null };
  const errors = validateRows([bad], 'fr-x', 'logo/fr/x', none);
  assert.ok(errors.some((e) => e.includes('agency_id')));
  assert.ok(errors.some((e) => e.includes('line_id is required')));
  assert.ok(errors.some((e) => e.includes('unknown type')));
  assert.ok(errors.some((e) => e.includes('isPriority')));
});

test('rows: missing logo file and duplicates', () => {
  const a = { fields: ['fr-x', '1', 'A', 'metro/A.png', 'SUBWAY', '0', '0'], raw: null };
  const b = { fields: ['fr-x', '1', 'B', 'metro/B.png', 'SUBWAY', '0', '0'], raw: null };
  const errors = validateRows([a, b], 'fr-x', 'logo/fr/x', (p) => p === 'logo/fr/x/metro/A.png');
  assert.ok(errors.some((e) => e.includes('already used')));
  assert.ok(errors.some((e) => e.includes('logo not found')));
});

test('rules: valid file', () => {
  const rules = {
    modeFixes: [{ match: '^OUIGO\\b', mode: 'HIGHSPEED_RAIL' }],
    brands: [{ match: '^OUIGO\\b', name: 'OUIGO', logo: 'brands/ouigo.png' }],
    modeLogos: { HIGHSPEED_RAIL: 'brands/tgv.png' },
    missionCode: '^[A-Z][A-Z0-9]{3}$',
    copiedLines: ['TER'],
    trainCategories: ['ICE', 'RJX'],
    markerIcons: [{ lines: '^RER', icon: 'rer', name: 'RER' }],
  };
  assert.deepEqual(validateRules(rules, 'logo/fr/x', has), []);
});

test('rules: reports every kind of error', () => {
  const rules = {
    unknown: 1,
    modeFixes: [{ match: '(', mode: 'PLANE' }],
    brands: [{ match: 'a', name: 'X' }, { match: 'b', name: 'X', logo: 'x.png' }, { match: 'c', name: ' ' }],
    modeLogos: { NOPE: 'x.png' },
    copiedLines: [''],
    trainCategories: ['TOOLONG1'],
    markerIcons: [{ lines: 'x', icon: 'rocket', name: ' ' }],
  };
  const errors = validateRules(rules, 'logo/fr/x', none).join('\n');
  for (const part of ['unknown field', 'invalid regular expression', 'unknown mode "PLANE"', 'already used',
    'logo not found', 'brand name expected', 'unknown mode "NOPE"', 'copiedLines', 'unknown icon', 'name expected', 'trainCategories']) {
    assert.ok(errors.includes(part), `missing: ${part}\n${errors}`);
  }
});

test('network: folder, feeds and duplicates', () => {
  const ids = new Set(['fr-star']);
  assert.deepEqual(validateNetwork({ country: 'fr', folder: 'new-net', feeds: ['fr-x'], isNew: true }, ids), []);
  assert.ok(validateNetwork({ country: 'fr', folder: 'Star', feeds: [], isNew: true }, ids).length >= 2);
  assert.ok(validateNetwork({ country: 'fr', folder: 'star', feeds: ['a'], isNew: true }, ids)[0].includes('already exists'));
});

test('images: magic bytes decide, not the extension', () => {
  assert.equal(validateImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0])).ext, 'png');
  assert.equal(validateImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])).ext, 'jpg');
  assert.ok(validateImage(new TextEncoder().encode('<svg></svg>')).error);
  assert.ok(validateImage(new Uint8Array(6 * 1024 * 1024)).error);
});

test('paths', () => {
  assert.equal(logoRepoPath('metro/A.png', 'logo/fr/x'), 'logo/fr/x/metro/A.png');
  assert.equal(logoRepoPath('/logo/fr/y/a.png', 'logo/fr/x'), 'logo/fr/y/a.png');
  assert.equal(logoRepoPath('https://hexatransit.fr/assets/logo/fr/y/a.png', 'logo/fr/x'), 'logo/fr/y/a.png');
  assert.equal(logoRepoPath('https://example.org/a.png', 'logo/fr/x'), null);
  assert.equal(logoRepoPath('assets/icons/x.png', 'logo/fr/x'), null);
  assert.equal(safeFileName('Métro ../A 1'), 'Metro_.._A_1');
});

// The editor must accept what the repository already contains.
test('every existing rules.json passes the editor validation', { skip: !existsSync('logo') }, () => {
  for (const country of readdirSync('logo')) {
    for (const net of existsSync(join('logo', country)) ? readdirSync(join('logo', country)) : []) {
      const dir = join('logo', country, net);
      const file = join(dir, 'rules.json');
      if (!existsSync(file)) continue;
      const errors = validateRules(JSON.parse(readFileSync(file, 'utf8')), dir.replaceAll('\\', '/'), (p) => existsSync(p));
      assert.deepEqual(errors, [], file);
    }
  }
});
