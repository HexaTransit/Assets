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

// ---- Editing one line ----

import { lineLengthKm, featureLengthKm, setLinePath, removeSegment, simplifyFeature, revertFeature } from '../src/shapes.js';

const FILE = `{"type": "FeatureCollection", "features": [
{"type":"Feature","properties":{"lineId":"A","name":"Line A","color":"#FF1400"},"geometry":{"type":"MultiLineString","coordinates":[[[2,48],[2.001,48.001],[2.002,48]],[[3,49],[3.1,49.1]]]}},
{"type":"Feature","properties":{"lineId":"B"},"geometry":{"type":"MultiLineString","coordinates":[[[4,50],[4.1,50.1]]]}}
]}
`;

test('length of a path in kilometres', () => {
  assert.ok(Math.abs(lineLengthKm([[2, 48], [2, 49]]) - 111.19) < 0.1, 'one degree of latitude');
  assert.equal(lineLengthKm([[2, 48]]), 0);
  assert.ok(featureLengthKm({ lines: [[[0, 0], [0, 1]], [[0, 0], [0, 1]]] }) > 222);
});

test('replace or append the path of a line, create it when missing', () => {
  const features = parseShapesFile(FILE);
  const wiggle = Array.from({ length: 300 }, (_, i) => [5 + i * 0.001, 45 + Math.sin(i / 30) * 0.00005]);
  const replaced = setLinePath(features, 'A', [wiggle], { tolerance: 10 });
  assert.equal(features.length, 2);
  assert.equal(replaced.feature.lines.length, 1, 'replaced: one segment');
  assert.ok(replaced.after < replaced.before / 10, `${replaced.before} -> ${replaced.after}`);
  assert.equal(replaced.feature.raw, null);
  assert.equal(replaced.feature.props.name, 'Line A', 'other properties kept');
  const appended = setLinePath(features, 'A', [[[6, 46], [6.1, 46.1]]], { mode: 'append' });
  assert.equal(appended.feature.lines.length, 2);
  const created = setLinePath(features, 'C', [[[7, 47], [7.1, 47.1]]], { name: 'Line C', color: '#00ff00' });
  assert.equal(features.length, 3);
  assert.deepEqual(created.feature.props, { lineId: 'C', name: 'Line C', color: '#00FF00' });
  assert.equal(features[1].raw, FILE.split('\n')[2].replace(/,$/, ''), 'other lines untouched');
  assert.ok(setLinePath(features, 'D', [[[1, 1], [1, 1]]]).error);
  assert.equal(features.length, 3, 'nothing created for an unusable path');
});

test('remove a segment, simplify a path, revert a line to the file', () => {
  const features = parseShapesFile(FILE);
  const a = features[0];
  assert.equal(a.lines.length, 2);
  removeSegment(a, 1);
  assert.equal(a.lines.length, 1);
  assert.equal(a.raw, null);
  assert.equal(serializeShapes(features).includes('"coordinates":[[[2,48],[2.001,48.001],[2.002,48]]]'), true);
  const s = simplifyFeature(a, 500);
  assert.deepEqual([s.before, s.after], [3, 2]);
  assert.equal(revertFeature(a), true);
  assert.equal(a.lines.length, 2);
  assert.equal(serializeShapes(features), FILE, 'the file is written back byte for byte');
  const fresh = setLinePath(features, 'Z', [[[1, 1], [1.1, 1.1]]]).feature;
  assert.equal(revertFeature(fresh), false, 'a line added in this session has nothing to go back to');
});

// ---- Editing points ----

import { moveVertex, insertVertex, deleteVertex, addSegment, createHistory } from '../src/shapes.js';

test('move, insert and delete a point (rounded to 5 decimals)', () => {
  const features = parseShapesFile(FILE);
  const a = features[0];
  moveVertex(a, 0, 1, [2.0012345678, 48.0019999999]);
  assert.deepEqual(a.lines[0][1], [2.00123, 48.002]);
  assert.equal(a.raw, null);
  insertVertex(a, 0, 0, [2.0005, 48.0005]);
  assert.deepEqual(a.lines[0].map((p) => p[0]), [2, 2.0005, 2.00123, 2.002]);
  assert.equal(deleteVertex(a, 0, 1), true);
  assert.equal(a.lines[0].length, 3);
  assert.equal(deleteVertex(a, 1, 0), false, 'a segment of two points is kept');
  assert.equal(a.lines[1].length, 2);
  assert.equal(features[1].raw !== null, true, 'other lines untouched');
});

test('draw a new segment', () => {
  const a = parseShapesFile(FILE)[0];
  assert.equal(addSegment(a, [[7, 47], [7.00000001, 47.000000001]]), -1, 'two identical points after rounding');
  assert.equal(a.lines.length, 2);
  assert.equal(addSegment(a, [[7, 47], [7, 47], [7.1, 47.1]]), 2);
  assert.deepEqual(a.lines[2], [[7, 47], [7.1, 47.1]]);
});

test('undo and redo the edits of a line', () => {
  const features = parseShapesFile(FILE);
  const a = features[0];
  const history = createHistory(a);
  assert.equal(history.canUndo, false);
  history.checkpoint(); moveVertex(a, 0, 0, [9, 9]);
  history.checkpoint(); deleteVertex(a, 0, 1);
  history.checkpoint(); addSegment(a, [[1, 1], [2, 2]]);
  assert.equal(a.lines.length, 3);
  assert.equal(history.undo(), true);
  assert.equal(a.lines.length, 2);
  assert.equal(history.undo() && history.undo(), true);
  assert.equal(history.canUndo, false);
  assert.equal(history.undo(), false);
  assert.equal(serializeShapes(features).includes('[[2,48],[2.001,48.001],[2.002,48]]'), true, 'back to the file');
  assert.equal(history.redo(), true);
  assert.deepEqual(a.lines[0][0], [9, 9]);
  history.checkpoint(); moveVertex(a, 0, 0, [8, 8]);
  assert.equal(history.canRedo, false, 'a new edit drops the redo stack');
});
