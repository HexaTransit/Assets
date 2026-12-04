// Reading a GTFS archive in the browser (a .zip chosen by the contributor, when the
// server cannot download the feed): zip entries, CSV rows, and the shapes of some routes.
// Same output as gtfs_shapes.php, which does the same work on the server.

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

/**
 * Entries of a zip archive: Map name -> {name, method, size, offset, compressedSize}.
 * Only "stored" and "deflate" entries can be read (that is what GTFS archives use).
 */
export function zipEntries(buffer) {
  const view = new DataView(buffer);
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  if (p === 0xffffffff || count === 0xffff) throw new Error('zip64 archives are not supported');
  const entries = new Map();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== CENTRAL) throw new Error('damaged zip archive');
    const nameLen = view.getUint16(p + 28, true);
    const entry = {
      method: view.getUint16(p + 10, true),
      compressedSize: view.getUint32(p + 20, true),
      size: view.getUint32(p + 24, true),
      offset: view.getUint32(p + 42, true),
      name: decoder.decode(new Uint8Array(buffer, p + 46, nameLen)),
    };
    entries.set(entry.name, entry);
    p += 46 + nameLen + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  return entries;
}

/** The entry whose file name is `name` (at the root or in a folder), or null. */
export function findEntry(entries, name) {
  for (const e of entries.values()) if (e.name === name || e.name.endsWith(`/${name}`)) return e;
  return null;
}

/** Stream of the uncompressed bytes of an entry. */
function entryStream(buffer, entry) {
  const view = new DataView(buffer);
  const local = entry.offset;
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const raw = new Blob([new Uint8Array(buffer, start, entry.compressedSize)]).stream();
  if (entry.method === 0) return raw;
  if (entry.method === 8) return raw.pipeThrough(new DecompressionStream('deflate-raw'));
  throw new Error(`${entry.name}: unsupported compression`);
}

/** Splits one CSV record (comma-separated, RFC 4180 quotes). */
export function splitCsv(line) {
  if (!line.includes('"')) return line.split(',');
  const fields = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { fields.push(cur); cur = ''; } else cur += c;
  }
  fields.push(cur);
  return fields;
}

const quotes = (s) => { let n = 0; for (let i = s.indexOf('"'); i !== -1; i = s.indexOf('"', i + 1)) n++; return n; };

/**
 * Rows of a CSV file of the archive, as objects keyed by the header, without holding the whole
 * text in memory (shapes.txt can weigh hundreds of MB). Null when the file is missing.
 */
export async function* csvRows(buffer, entries, name) {
  const entry = findEntry(entries, name);
  if (!entry) return;
  const reader = entryStream(buffer, entry).pipeThrough(new TextDecoderStream()).getReader();
  let header = null;
  let carry = '';
  let pending = ''; // a record cut by a newline inside quotes
  const record = (line) => {
    const text = pending ? `${pending}\n${line}` : line;
    if (quotes(text) % 2) { pending = text; return null; }
    pending = '';
    if (!text.trim()) return null;
    const fields = splitCsv(text.replace(/\r$/, ''));
    if (!header) { header = fields.map((f, i) => (i ? f : f.replace(/^﻿/, '')).trim()); return null; }
    const row = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = fields[i] ?? '';
    return row;
  };
  for (;;) {
    const { value, done } = await reader.read();
    const text = carry + (value ?? '');
    const lines = text.split('\n');
    carry = done ? '' : lines.pop();
    for (const line of lines) { const row = record(line); if (row) yield row; }
    if (done) break;
  }
}

export const gtfsColor = (value) => {
  const v = String(value ?? '').trim().replace(/^#/, '');
  return /^[0-9a-f]{6}$/i.test(v) ? `#${v.toUpperCase()}` : null;
};

/**
 * Shapes of the routes `wanted` (Set of route_id) of a GTFS archive, like gtfs_shapes.php:
 * {hasShapes, routes: {route_id: {color, shapes: [[[lon, lat], …], …]}}}.
 */
export async function extractShapes(buffer, wanted) {
  const entries = zipEntries(buffer);
  if (!findEntry(entries, 'trips.txt')) throw new Error('this archive is not a GTFS (no trips.txt)');
  const colors = new Map();
  for await (const r of csvRows(buffer, entries, 'routes.txt')) {
    if (wanted.has(r.route_id)) colors.set(r.route_id, gtfsColor(r.route_color));
  }
  const shapeIds = new Map(); // route_id -> Set of shape_id
  const needed = new Set();
  for await (const t of csvRows(buffer, entries, 'trips.txt')) {
    if (!t.shape_id || !wanted.has(t.route_id)) continue;
    if (!shapeIds.has(t.route_id)) shapeIds.set(t.route_id, new Set());
    shapeIds.get(t.route_id).add(t.shape_id);
    needed.add(t.shape_id);
  }
  if (!findEntry(entries, 'shapes.txt')) return { hasShapes: false, routes: {} };
  const points = new Map(); // shape_id -> [seq, lon, lat][]
  for await (const row of csvRows(buffer, entries, 'shapes.txt')) {
    if (!needed.has(row.shape_id)) continue;
    if (!points.has(row.shape_id)) points.set(row.shape_id, []);
    points.get(row.shape_id).push([Number(row.shape_pt_sequence), Number(row.shape_pt_lon), Number(row.shape_pt_lat)]);
  }
  const lines = new Map();
  for (const [id, pts] of points) {
    pts.sort((a, b) => a[0] - b[0]);
    const line = [];
    for (const [, lon, lat] of pts) {
      const last = line.at(-1);
      if (!last || last[0] !== lon || last[1] !== lat) line.push([lon, lat]);
    }
    if (line.length >= 2) lines.set(id, line);
  }
  const routes = {};
  for (const [routeId, ids] of shapeIds) {
    const seen = new Set();
    const shapes = [];
    for (const id of [...ids].sort()) {
      const line = lines.get(id);
      if (!line) continue;
      const key = JSON.stringify(line);
      if (seen.has(key)) continue;
      seen.add(key);
      shapes.push(line);
    }
    if (shapes.length) routes[routeId] = { color: colors.get(routeId) ?? null, shapes };
  }
  return { hasShapes: true, routes };
}
