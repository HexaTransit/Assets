// Generation of the line paths from the GTFS of the network (shapes.txt), in the
// Shapes tab. Port of .github/scripts/generate_line_shapes.py (--source gtfs):
// the cleaning (clean()) must stay in step with it.
//
// The raw shapes come from gtfs_shapes.php (the server downloads the feed of the
// Transitous list), or from a GTFS archive chosen by the contributor (gtfs.js).

import { CONFIG } from '../config.js';
import { edited } from './shapes.js';
import { extractShapes, gtfsColor } from './gtfs.js';
import { isHeader } from './groups.js';

export const TOLERANCE_M = 10;
export const DECIMALS = 5;

const round = (v) => Number(v.toFixed(DECIMALS));
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1];

// ---- Cleaning (generate_line_shapes.py: _chains, _join, _simplify, _drop_redundant) ----

/**
 * Network of segments of a line without duplicates (the variants of a line overlap), glued back into
 * polylines as long as possible, cut at the forks.
 */
export function chains(lines) {
  const nodes = new Map(); // key -> {p, adj: Map key -> node}
  const node = (p) => {
    const key = `${p[0]},${p[1]}`;
    let n = nodes.get(key);
    if (!n) { n = { p, key, adj: new Map() }; nodes.set(key, n); }
    return n;
  };
  for (const line of lines) {
    const pts = line.map((p) => node([round(p[0]), round(p[1])]));
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]; const b = pts[i];
      if (a !== b) { a.adj.set(b.key, b); b.adj.set(a.key, a); }
    }
  }
  const used = new Set();
  const edge = (a, b) => (a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`);
  const walk = (start, nxt) => {
    const path = [start, nxt];
    used.add(edge(start, nxt));
    let prev = start; let cur = nxt;
    while (cur.adj.size === 2) {
      const follow = [...cur.adj.values()].find((n) => n !== prev);
      const e = edge(cur, follow);
      if (used.has(e)) break;
      used.add(e);
      path.push(follow);
      prev = cur; cur = follow;
    }
    return path.map((n) => n.p);
  };
  const sorted = [...nodes.values()].sort((a, b) => cmp(a.p, b.p));
  const out = [];
  for (const n of [...sorted.filter((x) => x.adj.size !== 2), ...sorted]) {
    for (const next of [...n.adj.values()].sort((a, b) => cmp(a.p, b.p))) {
      if (!used.has(edge(n, next))) out.push(walk(n, next));
    }
  }
  return join(out);
}

/** Glues two by two, at each fork, the pieces that go on the most straight: fewer polylines to draw. */
export function join(input) {
  const pieces = input.map((c) => [...c]);
  const alive = new Set(pieces.map((_, i) => i));
  const same = (p, q) => p[0] === q[0] && p[1] === q[1];
  let changed = true;
  while (changed) {
    changed = false;
    const ends = new Map(); // node key -> {p, list: [[piece, atStart]]}
    const add = (p, item) => {
      const key = `${p[0]},${p[1]}`;
      if (!ends.has(key)) ends.set(key, { p, list: [] });
      ends.get(key).list.push(item);
    };
    for (const i of [...alive].sort((a, b) => a - b)) {
      const c = pieces[i];
      if (same(c[0], c.at(-1))) continue; // closed loop
      add(c[0], [i, true]);
      add(c.at(-1), [i, false]);
    }
    const taken = new Set();
    for (const { p: node, list } of [...ends.values()].sort((a, b) => cmp(a.p, b.p))) {
      let free = list.filter(([i]) => !taken.has(i));
      while (free.length >= 2) {
        const direction = ([i, start]) => {
          const c = pieces[i];
          const q = start ? c[1] : c.at(-2);
          const d = [q[0] - node[0], q[1] - node[1]];
          const n = Math.hypot(d[0], d[1]) || 1;
          return [d[0] / n, d[1] / n];
        };
        // Straightest pair: the most opposite directions
        let best = null; let bestDot = Infinity;
        for (let x = 0; x < free.length; x++) {
          for (let y = x + 1; y < free.length; y++) {
            if (free[x][0] === free[y][0]) continue;
            const u = direction(free[x]); const v = direction(free[y]);
            const dot = u[0] * v[0] + u[1] * v[1];
            if (dot < bestDot) { bestDot = dot; best = [free[x], free[y]]; }
          }
        }
        if (!best) break;
        const [[i, iStart], [j, jStart]] = best;
        const a = iStart ? [...pieces[i]].reverse() : pieces[i]; // ends at the node
        const b = jStart ? pieces[j] : [...pieces[j]].reverse(); // starts at the node
        pieces[i] = [...a, ...b.slice(1)];
        alive.delete(j);
        taken.add(i); taken.add(j);
        free = free.filter(([k]) => k !== i && k !== j);
        changed = true;
      }
    }
  }
  return [...alive].sort((a, b) => a - b).map((i) => pieces[i]);
}

/** Douglas-Peucker in locally projected coordinates (same formula as the script). */
export function simplify(points, tol) {
  if (points.length < 3) return points;
  const k = 111320;
  const c = Math.cos((points[0][1] * Math.PI) / 180);
  const xy = points.map((p) => [p[0] * k * c, p[1] * k]);
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = xy[a]; const [bx, by] = xy[b];
    const dx = bx - ax; const dy = by - ay;
    const norm = Math.hypot(dx, dy);
    let best = 0; let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i];
      const d = norm ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / norm : Math.hypot(px - ax, py - ay);
      if (d > best) { best = d; idx = i; }
    }
    if (best > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * Removes the pieces that run along a longer piece of the same line (platforms, double track a few
 * metres apart): a piece is kept when more than keepRatio of its length is farther than tolM from
 * the pieces already kept.
 */
export function dropRedundant(paths, tolM = 15, keepRatio = 0.15) {
  if (!paths.length) return paths;
  const kx = 111320 * Math.cos((paths[0][0][1] * Math.PI) / 180);
  const ky = 111320;
  const xy = (p) => [p[0] * kx, p[1] * ky];
  const cell = tolM * 2;
  const grid = new Map();
  const add = (path) => {
    const pts = path.map(xy);
    for (let s = 1; s < pts.length; s++) {
      const a = pts[s - 1]; const b = pts[s];
      for (let i = Math.floor(Math.min(a[0], b[0]) / cell) - 1; i < Math.floor(Math.max(a[0], b[0]) / cell) + 2; i++) {
        for (let j = Math.floor(Math.min(a[1], b[1]) / cell) - 1; j < Math.floor(Math.max(a[1], b[1]) / cell) + 2; j++) {
          const key = `${i},${j}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push([a, b]);
        }
      }
    }
  };
  const near = (x, y) => {
    for (const [a, b] of grid.get(`${Math.floor(x / cell)},${Math.floor(y / cell)}`) || []) {
      const dx = b[0] - a[0]; const dy = b[1] - a[1];
      const n = dx * dx + dy * dy;
      const t = n === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / n));
      if (Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) <= tolM) return true;
    }
    return false;
  };
  const samples = (path) => { // a point every ~10 m along the piece
    const out = [];
    for (let s = 1; s < path.length; s++) {
      const [ax, ay] = xy(path[s - 1]); const [bx, by] = xy(path[s]);
      const n = Math.max(1, Math.floor(Math.hypot(bx - ax, by - ay) / 10));
      for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    out.push(xy(path.at(-1)));
    return out;
  };
  const sized = paths.map((p) => ({ p, pts: samples(p) })).sort((a, b) => b.pts.length - a.pts.length);
  const kept = [];
  for (const { p, pts } of sized) {
    const far = pts.filter(([x, y]) => !near(x, y)).length;
    if (!kept.length || far / pts.length > keepRatio) { kept.push(p); add(p); }
  }
  return stitch(kept, paths, tolM);
}

/** Closest point to (x, y) on the segments of the grid (outside piece `skip`), within `limit`: [d, [x, y]] or null. */
function nearPoint(grid, cell, x, y, skip, limit) {
  let best = null;
  const cx = Math.floor(x / cell); const cy = Math.floor(y / cell);
  for (let i = cx - 1; i <= cx + 1; i++) {
    for (let j = cy - 1; j <= cy + 1; j++) {
      for (const [idx, a, b] of grid.get(`${i},${j}`) || []) {
        if (idx === skip) continue;
        const dx = b[0] - a[0]; const dy = b[1] - a[1];
        const n = dx * dx + dy * dy;
        const t = n === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / n));
        const d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
        if (d <= limit && (best === null || d < best[0])) best = [d, [a[0] + t * dx, a[1] + t * dy]];
      }
    }
  }
  return best;
}

/**
 * Joins the ends left hanging by dropRedundant(): an end that touched (within joinM) another piece before the
 * redundant pieces were removed, and touches nothing now, is extended to the closest point of the other kept
 * pieces, snapM at most (the removed piece made the junction). An end that touched nothing is a terminus.
 */
export function stitch(kept, paths, joinM, snapM = 80) {
  if (!kept.length) return kept;
  const kx = 111320 * Math.cos((paths[0][0][1] * Math.PI) / 180);
  const ky = 111320;
  const cell = snapM;
  const index = (items) => {
    const grid = new Map();
    items.forEach((path, idx) => {
      const pts = path.map((p) => [p[0] * kx, p[1] * ky]);
      for (let s = 1; s < pts.length; s++) {
        const a = pts[s - 1]; const b = pts[s];
        for (let i = Math.floor(Math.min(a[0], b[0]) / cell); i < Math.floor(Math.max(a[0], b[0]) / cell) + 1; i++) {
          for (let j = Math.floor(Math.min(a[1], b[1]) / cell); j < Math.floor(Math.max(a[1], b[1]) / cell) + 1; j++) {
            const key = `${i},${j}`;
            if (!grid.has(key)) grid.set(key, []);
            grid.get(key).push([idx, a, b]);
          }
        }
      }
    });
    return grid;
  };
  const before = index(paths); const after = index(kept);
  const out = kept.map((p) => [...p]);
  kept.forEach((path, idx) => {
    const origin = paths.indexOf(path);
    for (const atStart of [true, false]) {
      const p = atStart ? path[0] : path.at(-1);
      const x = p[0] * kx; const y = p[1] * ky;
      if (nearPoint(after, cell, x, y, idx, 1)) continue; // joined
      if (!nearPoint(before, cell, x, y, origin === -1 ? null : origin, joinM)) continue; // terminus
      const hit = nearPoint(after, cell, x, y, idx, snapM);
      if (!hit) continue;
      const q = [round(hit[1][0] / kx), round(hit[1][1] / ky)];
      if (q[0] !== p[0] || q[1] !== p[1]) { if (atStart) out[idx].unshift(q); else out[idx].push(q); }
    }
  });
  return out;
}

/**
 * Merges the routes of a line (shapes of a GTFS, each in one piece): the longest is kept whole, and of the next
 * ones only the stretches farther than tolM from what is kept (one-way street, branch, terminus), of minRun points
 * (~10 m each) at least, hooked at both ends to the closest point of the kept path. Otherwise the two directions of a
 * line, on parallel lanes a few metres apart, take turns piece by piece: as many joints where the app, which draws the
 * lines side by side, shifts the line by one slot. Port of _cover of the script.
 */
export function cover(input, tolM = 15, minRun = 3) {
  const routes = input.filter((r) => r.length >= 2);
  if (!routes.length) return routes;
  const kx = 111320 * Math.cos((routes[0][0][1] * Math.PI) / 180);
  const ky = 111320;
  const xy = (p) => [p[0] * kx, p[1] * ky];
  const lonlat = (q) => [round(q[0] / kx), round(q[1] / ky)];
  const length = (route) => {
    const pts = route.map(xy);
    let sum = 0;
    for (let i = 1; i < pts.length; i++) sum += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return sum;
  };
  const samples = (route) => {
    const out = [];
    for (let s = 1; s < route.length; s++) {
      const [ax, ay] = xy(route[s - 1]); const [bx, by] = xy(route[s]);
      const n = Math.max(1, Math.floor(Math.hypot(bx - ax, by - ay) / 10));
      for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    out.push(xy(route.at(-1)));
    return out;
  };
  const cell = tolM * 2;
  const grid = new Map();
  const add = (path) => {
    const pts = path.map(xy);
    for (let s = 1; s < pts.length; s++) {
      const a = pts[s - 1]; const b = pts[s];
      for (let i = Math.floor(Math.min(a[0], b[0]) / cell) - 1; i < Math.floor(Math.max(a[0], b[0]) / cell) + 2; i++) {
        for (let j = Math.floor(Math.min(a[1], b[1]) / cell) - 1; j < Math.floor(Math.max(a[1], b[1]) / cell) + 2; j++) {
          const key = `${i},${j}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push([a, b]);
        }
      }
    }
  };
  const nearest = (x, y) => {
    let best = tolM; let out = null;
    for (const [a, b] of grid.get(`${Math.floor(x / cell)},${Math.floor(y / cell)}`) || []) {
      const dx = b[0] - a[0]; const dy = b[1] - a[1];
      const n = dx * dx + dy * dy;
      const t = n === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / n));
      const d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
      if (d <= best) { best = d; out = [a[0] + t * dx, a[1] + t * dy]; }
    }
    return out;
  };
  const kept = [];
  const sorted = routes.map((r) => ({ r, len: length(r) })).sort((a, b) => b.len - a.len).map((x) => x.r);
  for (const route of sorted) {
    if (!kept.length) { kept.push(route.map((p) => [...p])); add(route); continue; }
    const pts = samples(route);
    const snap = pts.map(([x, y]) => nearest(x, y)); // null: far from the kept path
    const pieces = [];
    let i = 0;
    while (i < pts.length) {
      if (snap[i] !== null) { i++; continue; }
      let j = i;
      while (j + 1 < pts.length && snap[j + 1] === null) j++;
      if (j - i + 1 >= minRun) {
        const run = [...(i ? [snap[i - 1]] : []), ...pts.slice(i, j + 1), ...(j + 1 < pts.length ? [snap[j + 1]] : [])];
        const piece = [];
        for (const q of run) {
          const p = lonlat(q);
          const last = piece.at(-1);
          if (!last || last[0] !== p[0] || last[1] !== p[1]) piece.push(p);
        }
        if (piece.length >= 2) pieces.push(piece);
      }
      i = j + 1;
    }
    for (const piece of pieces) { kept.push(piece); add(piece); }
  }
  return kept;
}

/**
 * Deduplicates, glues, simplifies and rounds the polylines of a line, then removes the redundant pieces.
 * `routes`: the polylines are whole routes (shapes of a GTFS), merged first by cover().
 */
export function clean(input, { routes = false } = {}) {
  const lines = routes ? cover(input) : input;
  const out = [];
  for (const chain of chains(lines)) {
    const pts = simplify(chain.map((p) => [...p]), TOLERANCE_M);
    if (pts.length >= 2) out.push(pts);
  }
  return dropRedundant(out);
}

// ---- Lines to draw ------------------------------------------------------------

/** Mode of a group, from the icon of its header ("bus", "metro"…), like _mode() of the script. */
export function groupMode(group) {
  for (const item of group) {
    if (item && typeof item === 'object' && item.transportLogo) {
      return String(item.transportLogo).split('/').pop().split('_')[0].split('.')[0];
    }
  }
  return '';
}

/** Modes of the groups, in order, with their number of lines: [[mode, count]]. */
export function modesOf(groups) {
  const modes = new Map();
  for (const g of groups || []) {
    const mode = groupMode(g);
    modes.set(mode, (modes.get(mode) || 0) + g.filter((it) => it && !isHeader(it) && it.lineId).length);
  }
  return [...modes];
}

/**
 * lineId -> lineName of the lines to draw, in the order of trafic.json: the lines that already have a path
 * (`existing`: what the contributor chose to keep, a line removed from the paths does not come back), and with
 * `addMissing` the lines without a path of the modes that are not skipped. Like main() of the script.
 */
export function linesToDraw(groups, { existing = new Set(), addMissing = true, skip = new Set() } = {}) {
  const lines = new Map();
  for (const g of groups || []) {
    const drawable = addMissing && !skip.has(groupMode(g));
    for (const it of g) {
      if (!it || isHeader(it) || !it.lineId) continue;
      const id = String(it.lineId);
      if (!lines.has(id) && (existing.has(id) || drawable)) lines.set(id, it.lineName || '');
    }
  }
  return lines;
}

/**
 * Fetches the shapes of a single route (the line's route_id) from the feeds.
 * Tries each feed in turn until one succeeds, then returns the cleaned path.
 * Throws an Error with `url` when none of the feeds succeed.
 * `feeds`: list of feed ids ("fr-xxx"), or null to skip server-side fetch.
 */
export async function generateSingleLinePath(lineId, feeds) {
  const wanted = [lineId];
  for (const feed of feeds || []) {
    try {
      const out = await fetchFeedShapes(CONFIG.gtfsShapesUrl, feed, wanted);
      const found = mergeFound(new Map(), out);
      const raw = found.get(lineId);
      if (raw?.shapes?.length) {
        const path = clean(raw.shapes, { routes: true });
        if (path.length) return { path, color: raw.color };
      }
    } catch { /* try the next feed */ }
  }
  if (!feeds?.length) throw Object.assign(new Error('This network has no Transitous feed (transitous.json)'), { url: null });
  // Gather all the feed URLs for the file-picker fallback
  const { feedUrl } = await import('./transitous.js');
  const urls = [];
  for (const feed of feeds) {
    try {
      const url = await feedUrl(feed);
      if (url) urls.push({ feed, url });
    } catch {}
  }
  throw Object.assign(new Error('No shape found for this line in any of the feeds'), { url: urls.length ? urls : null });
}

// ---- Sources -------------------------------------------------------------------

/** Raw shapes of a Transitous feed, through gtfs_shapes.php. Throws an Error with `url` (the GTFS) when it fails. */
export async function fetchFeedShapes(endpoint, feed, routes) {
  let res;
  try {
    res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feed, routes: [...routes] }) });
  } catch {
    throw Object.assign(new Error('the server cannot be reached'), { url: null });
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON: no PHP here (local test server…) */ }
  if (!res.ok || !data || data.error) {
    throw Object.assign(new Error(data?.error || `the server answered ${res.status}`), { url: data?.url ?? null });
  }
  return data;
}

/** Raw shapes of a GTFS archive chosen by the contributor. */
export async function fileShapes(file, routes) {
  return extractShapes(await file.arrayBuffer(), new Set(routes));
}

/** Merges the raw shapes of several feeds (a later feed wins, like the script): Map lineId -> {color, shapes}. */
export function mergeFound(found, result) {
  for (const [id, r] of Object.entries(result.routes || {})) found.set(id, { ...r, color: gtfsColor(r.color) });
  return found;
}

// ---- Applying ------------------------------------------------------------------

/**
 * Cleans the raw shapes and sets them as the paths of their lines (the colour of the GTFS wins over
 * the current one, as in the script; a line without colour keeps its own). Lines missing from
 * `found` keep their path. Returns {done: [lineId], points}.
 */
export async function applyGenerated(features, lines, found, onProgress = () => {}) {
  const done = [];
  let points = 0;
  let n = 0;
  for (const [lineId, name] of lines) {
    const raw = found.get(lineId);
    if (!raw) continue;
    if (++n % 10 === 0) { onProgress(n); await new Promise((r) => setTimeout(r)); }
    const path = clean(raw.shapes, { routes: true });
    if (!path.length) continue;
    let f = features.find((x) => String(x.props.lineId) === lineId);
    if (!f) {
      f = { props: { lineId, ...(name ? { name } : {}) }, lines: [], raw: null, base: null };
      features.push(f);
    }
    f.lines = path;
    if (raw.color) f.props.color = raw.color;
    edited(f);
    done.push(lineId);
    points += path.reduce((s, l) => s + l.length, 0);
  }
  return { done, points };
}
