import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  GROUP_MODES, addMissingLines, groupFor, isHeader, lineIdsOf, modeOf, newGroup, newLine, transportLogoOf, validateGroups,
} from '../src/groups.js';
import { patchTrafic } from '../src/network-file.js';

const has = () => true;
const none = () => false;
const DIR = 'logo/fr/x';

test('modes and logos of the group headers', () => {
  assert.equal(transportLogoOf('metro'), 'assets/icons/transportMode/metro_white.png');
  assert.equal(modeOf('assets/icons/transportMode/rer_white.png'), 'rer');
  assert.equal(modeOf('whatever.png'), null);
  assert.deepEqual(newGroup('tram'), [{ transportLogo: 'assets/icons/transportMode/tram_white.png' }]);
  assert.equal(isHeader(newGroup()[0]), true);
  assert.equal(isHeader(newLine({ lineName: 'A' })), false);
  assert.ok(GROUP_MODES.includes('cable'));
});

test('lineIdsOf and groupFor', () => {
  const groups = [[...newGroup('metro'), newLine({ lineId: 'M1', lineName: 'Metro 1', lineLogo: 'metro/1.png' }), newLine({ lineName: 'No id', lineLogo: 'x.png' })]];
  assert.deepEqual([...lineIdsOf(groups)], [['M1', 'Metro 1']]);
  assert.equal(groupFor(groups, 'metro'), groups[0]);
  const bus = groupFor(groups, 'bus');
  assert.equal(groups.length, 2);
  assert.equal(modeOf(bus[0].transportLogo), 'bus');
});

test('lines of lines_picto.csv that are missing from the groups are added to the group of their mode', () => {
  const groups = [[...newGroup('metro'), newLine({ lineId: 'M1', lineName: 'Metro 1', lineLogo: 'metro/1.png' })]];
  const rows = [
    { fields: ['fr-x', 'M1', 'Metro 1', 'metro/1.png', 'SUBWAY', '0', '0'] },
    { fields: ['fr-x', 'M2', 'Metro 2', 'metro/2.png', 'SUBWAY', '0', '0'] },
    { fields: ['fr-x', 'B7', 'Bus 7', 'bus/7.png', 'BUS', '0', '0'] },
    { fields: ['fr-x', '', 'No id', 'bus/n.png', 'BUS', '0', '0'] },
    { fields: ['fr-x', 'F1', 'Ferry', 'ferry/1.png', 'FERRY', '0', '0'] },
    { fields: ['fr-x', 'P1', 'Plane', 'x/1.png', 'AIRPLANE', '0', '0'] },
  ];
  assert.equal(addMissingLines(groups, rows), 4);
  assert.deepEqual(groups.map((g) => modeOf(g[0].transportLogo)), ['metro', 'bus', 'ferry']);
  assert.deepEqual(groups[0].slice(1).map((l) => l.lineId), ['M1', 'M2']);
  assert.deepEqual(groups[1].slice(1).map((l) => l.lineId), ['B7', 'P1'], 'an unknown mode goes to the bus group');
  assert.equal(addMissingLines(groups, rows), 0, 'nothing more to add');
});

test('validation: only what changed is checked, with the rules of the schema', () => {
  const base = [[...newGroup('metro'), newLine({ lineId: 'M1', lineName: 'Metro 1', lineLogo: 'old/missing.png' })]];
  assert.deepEqual(validateGroups(base, base, DIR, none), { errors: [], warnings: [] }, 'legacy data is left alone');
  const groups = structuredClone(base);
  groups[0].push(newLine({ lineId: 'M2', lineName: ' ', lineLogo: 'metro/2.png' }));
  groups[0].push(newLine({ lineId: 'M3', lineName: 'Three', lineLogo: { textDisplay: '3', color: 'zz', textColor: '000000' } }));
  groups[0].push(newLine({ lineId: 'M4', lineName: 'Four', lineLogo: '' }));
  groups[0].push(newLine({ lineId: 'M5', lineName: 'Five', lineLogo: 'm/5.png', lineLogoDark: 'm/5_dark.png', isDisabled: 'yes' }));
  groups[0].push(newLine({ lineId: 'M1', lineName: 'Again', lineLogo: { textDisplay: 'A', color: 'ff0000', textColor: 'ffffff' } }));
  groups.push([{ transportLogo: '' }], [], [{ transportLogo: 'a', title: { fr: 'x' } }]);
  const { errors, warnings } = validateGroups(groups, base, DIR, none);
  const text = errors.join('\n');
  for (const part of ['lineName is required', 'colour badge needs', 'a logo is required', 'logo not found (logo/fr/x/metro/2.png)',
    'logo not found (logo/fr/x/m/5.png)', 'logo not found (logo/fr/x/m/5_dark.png)', 'isDisabled must be',
    'must be the header', 'at least its header', 'at least "en"']) {
    assert.ok(text.includes(part), `missing: ${part}\n${text}`);
  }
  assert.ok(warnings.some((w) => w.includes('"M1" appears 2 times')));
  assert.deepEqual(validateGroups(groups, base, DIR, has).errors.filter((e) => e.includes('logo not found')), []);
});

test('titles: a text, or texts per language with "en"', () => {
  const ok = [[{ transportLogo: 'a.png', title: { en: 'Other lines', fr: 'Autres lignes' } }], [{ transportLogo: 'b.png', title: 'Tokyo Metro', logo: 'operators/t.png' }]];
  assert.deepEqual(validateGroups(ok, [], DIR, has).errors, []);
  assert.ok(validateGroups([[{ transportLogo: 'a.png', title: { fr: 'Autres' } }]], [], DIR, has).errors.length);
  assert.ok(validateGroups([[{ transportLogo: 'a.png', title: '  ' }]], [], DIR, has).errors.length);
});

test('patching trafic.json with new groups changes only what differs', { skip: !existsSync('logo/fr/star/trafic.json') }, () => {
  const text = readFileSync('logo/fr/star/trafic.json', 'utf8').replace(/\r\n/g, '\n');
  const entry = JSON.parse(text);
  assert.equal(patchTrafic(text, { lines: structuredClone(entry.lines) }, 'fr-star').changed, false, 'same groups: no change');
  const edited = structuredClone(entry.lines);
  edited[0][1].lineName = 'Renamed line';
  const out = patchTrafic(text, { lines: edited }, 'fr-star');
  assert.equal(out.changed, true);
  const before = text.split('\n');
  const after = out.text.split('\n');
  assert.equal(after.length, before.length);
  assert.equal(after.filter((l, i) => l !== before[i]).length, 1, 'one line of the file differs');
});

test('every real trafic.json passes the validation, and its groups round-trip', () => {
  let n = 0;
  for (const c of existsSync('logo') ? readdirSync('logo') : []) {
    for (const net of existsSync(join('logo', c)) ? readdirSync(join('logo', c)) : []) {
      const file = join('logo', c, net, 'trafic.json');
      if (!existsSync(file)) continue;
      const dir = `logo/${c}/${net}`;
      const entry = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
      const { errors } = validateGroups(entry.lines, [], dir, (p) => existsSync(p));
      assert.deepEqual(errors, [], file);
      assert.equal(patchTrafic(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), { lines: structuredClone(entry.lines) }, `${c}-${net}`).changed, false, file);
      n++;
    }
  }
  assert.ok(n > 0);
});
