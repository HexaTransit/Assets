import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { applyGenerated, chains, clean, linesToDraw, mergeFound, modesOf, simplify, stitch } from '../src/shapes-gen.js';
import { csvRows, extractShapes, splitCsv, zipEntries } from '../src/gtfs.js';

// ---- Cleaning: same results as generate_line_shapes.py ----

test('clean() matches generate_line_shapes.py (fork, both directions, duplicate variant, parallel track)', () => {
  const trunk = Array.from({ length: 12 }, (_, i) => [2.30 + i * 0.001, 48.85 + (i % 2 ? 0.00002 : 0)]);
  const branch = Array.from({ length: 8 }, (_, i) => [2.306 + i * 0.001, 48.85 + i * 0.0008]);
  const parallel = trunk.slice(2, 9).map((p) => [p[0], p[1] + 0.00005]);
  const raw = [trunk, [...trunk].reverse(), branch, trunk.slice(0, 7), parallel];
  // Output of clean() in .github/scripts/generate_line_shapes.py for the same input
  assert.deepEqual(clean(raw), [[[2.3, 48.85], [2.311, 48.85002]], [[2.306, 48.85001], [2.306, 48.85], [2.313, 48.8556]]]);
});

test('clean(routes) keeps one direction whole and only where the other one leaves it (same output as the script)', () => {
  // two directions on parallel lanes 3 m apart, the return one leaving by a one-way street 60 m away in the middle
  const go = Array.from({ length: 11 }, (_, i) => [2.30 + i * 0.001, 48.85]);
  const back = [...Array.from({ length: 4 }, (_, i) => [2.31 - i * 0.001, 48.85003]), [2.306, 48.8506], [2.305, 48.8506],
    ...Array.from({ length: 5 }, (_, i) => [2.304 - i * 0.001, 48.85003])];
  assert.deepEqual(clean([go, back], { routes: true }), [
    [[2.3, 48.85003], [2.304, 48.85003], [2.305, 48.8506], [2.306, 48.8506], [2.307, 48.85003], [2.31, 48.85003]],
    [[2.30406, 48.85006], [2.30694, 48.85006]],
  ]);
});

test('stitch() closes the gap left by a removed piece, not a terminus (same output as _stitch of the script)', () => {
  const A = [[2.30, 48.85], [2.31, 48.85]];
  const C = [[2.3104, 48.8502], [2.32, 48.8502]];
  const B = [[2.31, 48.85], [2.3104, 48.8502]]; // removed: it joined A and C, ~35 m apart
  assert.deepEqual(stitch([A, C], [A, B, C], 15),
    [[[2.3, 48.85], [2.31, 48.85], [2.3104, 48.8502]], [[2.31, 48.85], [2.3104, 48.8502], [2.32, 48.8502]]]);
  const T = [[2.30, 48.86], [2.31, 48.86]]; // touched nothing before: a terminus stays as it is
  assert.deepEqual(stitch([T, C], [T, C], 15), [T, C]);
});

test('chains() merges overlapping variants and cuts at forks', () => {
  const a = [[0, 0], [1, 0], [2, 0]];
  const b = [[2, 0], [1, 0], [1, 1]]; // back, then a branch at (1, 0)
  const out = chains([a, b]);
  const edges = new Set(out.flatMap((l) => l.slice(1).map((p, i) => JSON.stringify([l[i], p].sort()))));
  assert.equal(edges.size, 3); // (0,0)-(1,0), (1,0)-(2,0), (1,0)-(1,1): no duplicate
  assert.equal(out.length, 2); // the straightest pair is glued: one through line + the branch
  assert.ok(out.some((l) => l.length === 3));
});

test('simplify() keeps the ends and drops points closer than the tolerance', () => {
  const line = [[2.3, 48.85], [2.301, 48.85001], [2.302, 48.85]];
  assert.deepEqual(simplify(line, 10), [[2.3, 48.85], [2.302, 48.85]]);
  assert.equal(simplify(line, 0.1).length, 3);
});

// ---- Lines to draw ----

const groups = [
  [{ transportLogo: 'assets/icons/transportMode/tram_white.png' }, { lineId: 'T1', lineName: 'T1' }, { lineId: 'T2', lineName: 'T2' }],
  [{ transportLogo: 'assets/icons/transportMode/bus_white.png' }, { lineId: '10', lineName: '10' }],
];

test('lines to draw: those that have a path, plus the lines without one of the modes not skipped', () => {
  assert.deepEqual(modesOf(groups), [['tram', 2], ['bus', 1]]);
  const bus = new Set(['bus']);
  assert.deepEqual([...linesToDraw(groups, { skip: bus })], [['T1', 'T1'], ['T2', 'T2']]);
  assert.equal(linesToDraw(groups).size, 3);
  // T2 was removed from the paths, bus 10 kept: only the lines that have a path, whatever their mode
  assert.deepEqual([...linesToDraw(groups, { existing: new Set(['T1', '10']), addMissing: false, skip: bus }).keys()], ['T1', '10']);
  assert.deepEqual([...linesToDraw(groups, { existing: new Set(['10']), addMissing: true, skip: bus }).keys()], ['T1', 'T2', '10']);
});

test('applyGenerated() replaces found lines, keeps the others, and takes the GTFS colour', async () => {
  const kept = { props: { lineId: 'T2', name: 'T2', color: '#111111' }, lines: [[[0, 0], [1, 1]]], raw: 'x', base: null };
  const replaced = { props: { lineId: 'T1', name: 'Tram 1', color: '#111111' }, lines: [[[0, 0], [1, 1]]], raw: 'x', base: null };
  const features = [replaced, kept];
  const found = mergeFound(new Map(), { routes: { T1: { color: '#FF0000', shapes: [[[2.3, 48.85], [2.31, 48.85]]] }, 10: { color: null, shapes: [[[2.3, 48.85], [2.31, 48.86]]] } } });
  const out = await applyGenerated(features, linesToDraw(groups, { skip: new Set(['bus']) }), found);
  assert.deepEqual(out.done, ['T1']);
  assert.deepEqual(replaced.lines, [[[2.3, 48.85], [2.31, 48.85]]]);
  assert.equal(replaced.props.color, '#FF0000');
  assert.equal(replaced.props.name, 'Tram 1');
  assert.equal(replaced.raw, null);
  assert.equal(kept.raw, 'x');
  assert.equal(features.length, 2); // bus 10 is not drawn
});

// ---- GTFS archive read in the browser ----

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
  const buf = Buffer.concat([...locals, cd, end]);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
}

test('splitCsv() handles quotes', () => {
  assert.deepEqual(splitCsv('a,"b,c","d ""e"""'), ['a', 'b,c', 'd "e"']);
  assert.deepEqual(splitCsv('a,,b'), ['a', '', 'b']);
});

test('csvRows() streams the rows of a file of the archive (BOM, CRLF, newline inside quotes)', async () => {
  const buf = makeZip({ 'gtfs/routes.txt': '﻿route_id,route_long_name\r\nA,"Line\r\nA"\r\nB,Line B\r\n' });
  const rows = [];
  for await (const r of csvRows(buf, zipEntries(buf), 'routes.txt')) rows.push(r);
  assert.deepEqual(rows, [{ route_id: 'A', route_long_name: 'Line\r\nA' }, { route_id: 'B', route_long_name: 'Line B' }]);
});

test('extractShapes() gives the distinct shapes of the wanted routes, like gtfs_shapes.php', async () => {
  const buf = makeZip({
    'routes.txt': 'route_id,route_color\nA,ff0000\nB,\n',
    'trips.txt': 'route_id,trip_id,shape_id\nA,1,s1\nA,2,s2\nA,3,s1\nA,4,s3\nB,5,s4\n',
    'shapes.txt': 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n'
      + 's1,48.1,2.1,2\ns1,48.0,2.0,1\ns1,48.0,2.0,0\n'   // unsorted, a repeated point
      + 's2,48.0,2.0,1\ns2,48.1,2.1,2\n'                  // same path as s1
      + 's3,48.5,2.5,1\n'                                  // a single point: dropped
      + 's4,49.0,3.0,1\ns4,49.1,3.1,2\n',
  });
  const out = await extractShapes(buf, new Set(['A']));
  assert.deepEqual(out, { hasShapes: true, routes: { A: { color: '#FF0000', shapes: [[[2.0, 48.0], [2.1, 48.1]]] } } });
  const none = await extractShapes(makeZip({ 'trips.txt': 'route_id,trip_id\nA,1\n' }), new Set(['A']));
  assert.deepEqual(none, { hasShapes: false, routes: {} });
  await assert.rejects(extractShapes(makeZip({ 'stops.txt': 'x\n' }), new Set(['A'])), /not a GTFS/);
});
