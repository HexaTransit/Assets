import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

import {
  parseShapesFile, serializeShapes, parseImport, guessLineId, simplifyLine, simplifyLines,
  traficInfo, declareShapes, validateShapes, countPoints,
} from '../src/shapes.js';

const lf = (s) => s.replace(/\r\n/g, '\n');
const REAL = ['logo/fr/idf', 'logo/jp/tokyo'].filter((d) => existsSync(`${d}/shapes.geojson`));

test('real shapes files are written back byte for byte', { skip: !REAL.length }, () => {
  for (const dir of REAL) {
    const text = lf(readFileSync(`${dir}/shapes.geojson`, 'utf8'));
    const features = parseShapesFile(text);
    assert.ok(features.length > 0);
    assert.ok(features.every((f) => f.raw), `${dir}: usual layout kept`);
    assert.equal(serializeShapes(features), text, dir);
  }
});

test('real shapes pass the editor checks against their trafic.json', { skip: !REAL.length }, () => {
  for (const dir of REAL) {
    const text = lf(readFileSync(`${dir}/shapes.geojson`, 'utf8'));
    const info = traficInfo(readFileSync(`${dir}/trafic.json`, 'utf8'));
    assert.equal(info.declared, 'shapes.geojson');
    assert.deepEqual(validateShapes(parseShapesFile(text), info.ids, text.length), [], dir);
  }
});

test('a file with another layout is parsed as a whole', () => {
  const text = JSON.stringify({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { lineId: 'A' }, geometry: { type: 'LineString', coordinates: [[2, 48], [2.1, 48.1]] } },
  ] }, null, 2);
  const features = parseShapesFile(text);
  assert.equal(features[0].raw, null);
  assert.equal(features[0].lines.length, 1);
  assert.match(serializeShapes(features), /"type":"MultiLineString","coordinates":\[\[\[2,48\],\[2\.1,48\.1\]\]\]/);
});

test('import: line geometries only, z dropped, bad points ignored', () => {
  const { features, skipped } = parseImport(JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { ref: 'A' }, geometry: { type: 'LineString', coordinates: [[2, 48, 100], [2.1, 48.1, 90], [500, 0]] } },
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [2, 48] } },
      { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: [[[2, 48]], [[2, 48], [2.2, 48.2]]] } },
    ],
  }));
  assert.equal(features.length, 2);
  assert.equal(skipped, 1);
  assert.deepEqual(features[0].lines, [[[2, 48], [2.1, 48.1]]]);
  assert.deepEqual(features[1].lines, [[[2, 48], [2.2, 48.2]]]);
});

test('import: guess the line from an id or a name', () => {
  const ids = new Map([['IDFM:C01742', 'RER A'], ['7-1001', 'Métro A']]);
  assert.equal(guessLineId({ ref: 'IDFM:C01742' }, ids), 'IDFM:C01742');
  assert.equal(guessLineId({ name: 'rer a' }, ids), 'IDFM:C01742');
  assert.equal(guessLineId({ name: 'Unknown' }, ids), '');
});

test('simplification keeps the ends, drops points within tolerance', () => {
  // Nearly straight line with a 1 m wiggle, then a real corner.
  const line = [[2, 48], [2.00005, 48.000009], [2.0001, 48], [2.0002, 48], [2.0002, 48.001]];
  const out = simplifyLine(line, 10);
  assert.deepEqual(out[0], [2, 48]);
  assert.deepEqual(out.at(-1), [2.0002, 48.001]);
  assert.ok(out.length < line.length);
  assert.ok(out.some((p) => p[0] === 2.0002 && p[1] === 48), 'the corner is kept');
  assert.equal(simplifyLine([[2, 48], [2, 48], [2, 48]], 10).length, 1, 'duplicates collapse');
  assert.deepEqual(simplifyLines([[[2, 48], [2, 48]]], 10), [], 'degenerate lines are dropped');
  assert.equal(countPoints([[[0, 0], [1, 1]], [[2, 2], [3, 3], [4, 4]]]), 5);
});

test('checks: ids, duplicates, colours, coordinates, size', () => {
  const ids = new Map([['A', 'Line A']]);
  const f = (props, lines) => ({ props, lines, raw: null });
  const good = f({ lineId: 'A', color: '#FF1400' }, [[[2, 48], [2.1, 48.1]]]);
  assert.deepEqual(validateShapes([good], ids, 100), []);
  const errors = validateShapes([
    f({}, [[[2, 48], [2.1, 48.1]]]),
    f({ lineId: 'B' }, [[[2, 48], [2.1, 48.1]]]),
    good, good,
    f({ lineId: 'A2', color: 'red' }, [[[2, 48]]]),
  ], ids, 6 * 1024 * 1024).join('\n');
  for (const part of ['lineId" is missing', 'not in trafic.json', 'several features', '#RRGGBB', 'invalid coordinates', 'more than 5 MB']) {
    assert.ok(errors.includes(part), `missing: ${part}\n${errors}`);
  }
});

test('declareShapes adds one line and keeps the file formatting', { skip: !existsSync('logo/fr/star/trafic.json') }, () => {
  const text = lf(readFileSync('logo/fr/star/trafic.json', 'utf8'));
  const out = declareShapes(text);
  assert.equal(out.changed, true);
  assert.equal(out.reformatted, false);
  const before = text.split('\n');
  const after = out.text.split('\n');
  assert.equal(after.length, before.length + 1);
  assert.ok(out.text.includes('"shapes": "shapes.geojson"'));
  assert.deepEqual(after.filter((l) => !l.includes('"shapes": "shapes.geojson"')), before);
  assert.equal(declareShapes(out.text).changed, false, 'already declared');
});

test('declareShapes refuses several networks in one file', () => {
  assert.ok(declareShapes('[{"companyId":"a","lines":[]},{"companyId":"b","lines":[]}]').error);
});
