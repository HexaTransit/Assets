// Line paths (shapes.geojson): parsing, import, simplification, checks.
// Mirrors .github/scripts/check_line_shapes.py and generate_line_shapes.py.
//
// A feature is {props, lines, raw}: `lines` is a list of [lon, lat] lists and
// `raw` the original text of the file line, kept while the feature is untouched
// so that a pull request only shows the lines that really changed.

import { patchTrafic } from './network-file.js';

export const MAX_SHAPES_BYTES = 5 * 1024 * 1024;
export const DECIMALS = 5;
const HEADER = '{"type": "FeatureCollection", "features": [';
const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

const isPoint = (p) => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number'
  && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

function geometryLines(geometry) {
  if (geometry?.type === 'LineString') return [geometry.coordinates];
  if (geometry?.type === 'MultiLineString') return geometry.coordinates;
  return null;
}

function toFeature(json, raw) {
  const lines = geometryLines(json.geometry);
  const props = json.properties && typeof json.properties === 'object' ? { ...json.properties } : {};
  const coordinates = Array.isArray(lines) ? lines.map((l) => (Array.isArray(l) ? l.map((p) => (Array.isArray(p) ? p.slice(0, 2) : p)) : l)) : [];
  return {
    props,
    lines: coordinates,
    geometryType: json.geometry?.type,
    raw,
    base: { props: structuredClone(props), lines: structuredClone(coordinates), raw }, // for revertFeature()
  };
}

/** Parses shapes.geojson, keeping the original text of each feature when the file has the usual layout. */
export function parseShapesFile(text) {
  const clean = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const lines = clean.split('\n').filter((l) => l.trim() !== '');
  if (lines[0]?.trim() === HEADER && lines.at(-1)?.trim() === ']}') {
    try {
      return lines.slice(1, -1).map((l) => {
        const raw = l.trim().replace(/,$/, '');
        return toFeature(JSON.parse(raw), raw);
      });
    } catch { /* unusual layout: parsed as a whole below */ }
  }
  const data = JSON.parse(clean);
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('not a FeatureCollection');
  return data.features.map((f) => toFeature(f, null));
}

export function serializeFeature(f) {
  return JSON.stringify({
    type: 'Feature',
    properties: f.props,
    geometry: { type: 'MultiLineString', coordinates: f.lines },
  });
}

export function serializeShapes(features) {
  if (!features.length) return '';
  return `${HEADER}\n${features.map((f) => f.raw ?? serializeFeature(f)).join(',\n')}\n]}\n`;
}

export const edited = (f) => { f.raw = null; };

// ---- Editing one line --------------------------------------------------------

const EARTH_KM = 6371.0088;

/** Length of a [lon, lat] line, in kilometres. */
export function lineLengthKm(line) {
  let km = 0;
  for (let i = 1; i < line.length; i++) {
    const [lon1, lat1] = line[i - 1];
    const [lon2, lat2] = line[i];
    const rad = Math.PI / 180;
    const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2
      + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
    km += 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  return km;
}

export const featureLengthKm = (f) => f.lines.reduce((sum, l) => sum + lineLengthKm(l), 0);

/**
 * Sets the path of a line from `lines` (simplified to `tolerance` metres): replaces the current path, or
 * adds the lines as new segments. Creates the feature when the line has none yet.
 * Returns {feature, before, after} (points before and after simplification) or {error}.
 */
export function setLinePath(features, lineId, lines, { mode = 'replace', tolerance = 10, name = '', color = '' } = {}) {
  const simplified = simplifyLines(lines, tolerance);
  const before = countPoints(lines);
  const after = countPoints(simplified);
  if (!simplified.length) return { error: 'no usable line (a line needs two different points)', before, after };
  const id = String(lineId);
  const c = isColor(color || '') ? color.toUpperCase() : '';
  let feature = features.find((f) => String(f.props.lineId) === id);
  if (feature) {
    feature.lines = mode === 'append' ? [...feature.lines, ...simplified] : simplified;
    if (c && !feature.props.color) feature.props.color = c;
    edited(feature);
  } else {
    feature = { props: { lineId: id, ...(name ? { name } : {}), ...(c ? { color: c } : {}) }, lines: simplified, raw: null, base: null };
    features.push(feature);
  }
  return { feature, before, after };
}

export function removeSegment(feature, index) {
  feature.lines.splice(index, 1);
  edited(feature);
}

/** Simplifies the current path of a line; returns the points before and after. */
export function simplifyFeature(feature, tolerance) {
  const before = countPoints(feature.lines);
  feature.lines = simplifyLines(feature.lines, tolerance);
  edited(feature);
  return { before, after: countPoints(feature.lines) };
}

/** Whether the feature differs from the file (a line added in this session always does). */
export function featureChanged(feature) {
  if (!feature.base) return true;
  return JSON.stringify([feature.props, feature.lines]) !== JSON.stringify([feature.base.props, feature.base.lines]);
}

/** Back to the state of the file; false for a line added in this session. */
export function revertFeature(feature) {
  if (!feature.base) return false;
  feature.props = structuredClone(feature.base.props);
  feature.lines = structuredClone(feature.base.lines);
  feature.raw = feature.base.raw;
  return true;
}

// ---- Editing points (map editor) ----------------------------------------------

const round5 = (v) => Number(Number(v).toFixed(DECIMALS));
const rounded = ([lon, lat]) => [round5(lon), round5(lat)];

export function moveVertex(feature, segment, index, lonlat) {
  feature.lines[segment][index] = rounded(lonlat);
  edited(feature);
}

/** Inserts a point after `index` of a segment. */
export function insertVertex(feature, segment, index, lonlat) {
  feature.lines[segment].splice(index + 1, 0, rounded(lonlat));
  edited(feature);
}

/** Removes a point; a segment keeps at least two. Returns whether it was removed. */
export function deleteVertex(feature, segment, index) {
  const line = feature.lines[segment];
  if (!line || line.length <= 2) return false;
  line.splice(index, 1);
  edited(feature);
  return true;
}

/** Adds a drawn segment; returns its index, or -1 when it has fewer than two different points. */
export function addSegment(feature, points) {
  const line = [];
  for (const p of points.map(rounded)) {
    const last = line.at(-1);
    if (!last || last[0] !== p[0] || last[1] !== p[1]) line.push(p);
  }
  if (line.length < 2) return -1;
  feature.lines.push(line);
  edited(feature);
  return feature.lines.length - 1;
}

/** Undo / redo of the edits of one line: call checkpoint() before each change. */
export function createHistory(feature, limit = 60) {
  const past = [];
  const future = [];
  const snapshot = () => structuredClone(feature.lines);
  return {
    checkpoint() { past.push(snapshot()); if (past.length > limit) past.shift(); future.length = 0; },
    undo() { if (!past.length) return false; future.push(snapshot()); feature.lines = past.pop(); edited(feature); return true; },
    redo() { if (!future.length) return false; past.push(snapshot()); feature.lines = future.pop(); edited(feature); return true; },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
  };
}

// ---- Import -----------------------------------------------------------------

/** Line features of any GeoJSON (FeatureCollection, Feature or bare geometry). Other geometries are counted and skipped. */
export function parseImport(text) {
  const data = JSON.parse(text.replace(/^﻿/, ''));
  const items = data.type === 'FeatureCollection' ? data.features
    : data.type === 'Feature' ? [data]
      : [{ type: 'Feature', properties: {}, geometry: data }];
  const features = [];
  let skipped = 0;
  for (const item of items || []) {
    const lines = geometryLines(item?.geometry);
    if (!lines) { skipped++; continue; }
    const clean = lines
      .map((l) => (Array.isArray(l) ? l.filter(isPoint).map((p) => [p[0], p[1]]) : []))
      .filter((l) => l.length >= 2);
    if (!clean.length) { skipped++; continue; }
    features.push({ props: item.properties && typeof item.properties === 'object' ? item.properties : {}, lines: clean });
  }
  return { features, skipped };
}

/** Best guess of the line (id of trafic.json) an imported feature is about, or ''. */
export function guessLineId(props, lineIds) {
  const values = Object.values(props || {}).filter((v) => typeof v === 'string' || typeof v === 'number').map(String);
  for (const v of values) if (lineIds.has(v)) return v;
  const byName = new Map([...lineIds].map(([id, name]) => [String(name).trim().toLowerCase(), id]));
  for (const v of values) { const id = byName.get(v.trim().toLowerCase()); if (id) return id; }
  return '';
}

// ---- Simplification ---------------------------------------------------------

const M_LAT = 110574;

function project(points) {
  const lat0 = points.reduce((s, p) => s + p[1], 0) / points.length;
  const kx = Math.cos((lat0 * Math.PI) / 180) * 111320;
  return points.map((p) => [p[0] * kx, p[1] * M_LAT]);
}

function segmentDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas-Peucker on one line, tolerance in metres. */
export function simplifyLine(points, tolerance) {
  const rounded = [];
  for (const p of points) {
    const q = [Number(p[0].toFixed(DECIMALS)), Number(p[1].toFixed(DECIMALS))];
    const last = rounded.at(-1);
    if (!last || last[0] !== q[0] || last[1] !== q[1]) rounded.push(q);
  }
  if (rounded.length <= 2 || tolerance <= 0) return rounded;
  const xy = project(rounded);
  const keep = new Uint8Array(rounded.length);
  keep[0] = keep[rounded.length - 1] = 1;
  const stack = [[0, rounded.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(xy[i], xy[a], xy[b]);
      if (d > max) { max = d; index = i; }
    }
    if (index !== -1 && max > tolerance) { keep[index] = 1; stack.push([a, index], [index, b]); }
  }
  return rounded.filter((_, i) => keep[i]);
}

export function simplifyLines(lines, tolerance) {
  return lines.map((l) => simplifyLine(l, tolerance)).filter((l) => l.length >= 2);
}

export const countPoints = (lines) => lines.reduce((n, l) => n + l.length, 0);

// ---- trafic.json ------------------------------------------------------------

/** Line ids (with their names) of a trafic.json, and the declared shapes file. */
export function traficInfo(text) {
  const data = JSON.parse(text.replace(/^﻿/, ''));
  const entries = Array.isArray(data) ? data : [data];
  const ids = new Map();
  for (const e of entries) {
    for (const group of e.lines || []) {
      for (const item of Array.isArray(group) ? group : [group]) {
        if (item && typeof item === 'object' && item.lineId) ids.set(String(item.lineId), item.lineName || '');
      }
    }
  }
  const declared = entries.map((e) => e.shapes).find((s) => typeof s === 'string') || null;
  return { ids, declared, entries: entries.length };
}

/** Declares `"shapes": "<file>"` in trafic.json (see patchTrafic). */
export function declareShapes(text, file = 'shapes.geojson', companyId = '') {
  const out = patchTrafic(text, { shapes: file }, companyId);
  return out;
}

// ---- Checks -----------------------------------------------------------------

export function validateShapes(features, lineIds, sizeBytes) {
  const errors = [];
  if (sizeBytes > MAX_SHAPES_BYTES) errors.push(`${(sizeBytes / 1048576).toFixed(1)} MB: more than 5 MB, simplify the paths`);
  const seen = new Set();
  features.forEach((f, i) => {
    const id = f.props.lineId;
    if (!id) { errors.push(`feature ${i + 1}: "lineId" is missing`); return; }
    if (!lineIds.has(String(id))) errors.push(`${id}: lineId is not in trafic.json`);
    if (seen.has(id)) errors.push(`${id}: several features for the same line`);
    seen.add(id);
    if ('color' in f.props && !COLOR_RE.test(String(f.props.color))) errors.push(`${id}: "color" must look like #RRGGBB`);
    if (!f.lines.length || !f.lines.every((l) => Array.isArray(l) && l.length >= 2 && l.every(isPoint))) {
      errors.push(`${id}: invalid coordinates (lists of [longitude, latitude])`);
    }
  });
  return errors;
}

export const isColor = (c) => COLOR_RE.test(c);
