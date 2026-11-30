import { h, svg, clear, append } from './dom.js';
import { state, loadShapes, notify } from './state.js';
import { countPoints, edited, guessLineId, isColor, parseImport, simplifyLines } from './shapes.js';

let selected = null; // lineId highlighted in the preview

export function renderShapesTab(root, ctx) {
  clear(root);
  if (!state.net) { root.append(h('p', { class: 'hint' }, 'Choose a network first.')); return; }
  const s = state.shapes;
  root.append(h('h2', {}, `Line paths of ${state.net.id}`));

  if (state.net.isNew) {
    root.append(h('p', { class: 'hint' }, 'Paths belong to the lines listed in the trafic.json of a network. ' +
      'Create the network first (pull request), then add its paths from the editor.'));
    return;
  }
  if (!s.loaded) {
    root.append(h('p', { class: 'hint' }, 'Loading…'));
    loadShapes(ctx.gh).then(() => renderShapesTab(root, ctx)).catch((e) => {
      clear(root);
      root.append(h('p', { class: 'err' }, `Cannot load the paths: ${e.message}`));
    });
    return;
  }
  if (s.external) {
    root.append(h('p', { class: 'hint' }, `The paths of this network are an external file (${s.declared}); the editor cannot change them.`));
    return;
  }
  if (s.traficText === null) {
    root.append(h('p', { class: 'hint' }, 'This network has no trafic.json: paths are attached to the lines it lists.'));
    return;
  }

  const preview = h('div', { class: 'map' });
  const list = h('tbody');
  const importBox = h('div');
  const summary = h('p', { class: 'hint' });

  const draw = () => {
    clear(list);
    for (const f of s.features) {
      const id = String(f.props.lineId ?? '');
      const known = s.ids.has(id);
      list.append(h('tr', { class: id === selected ? 'edited' : '' },
        h('td', {}, h('button', { type: 'button', class: 'link', onclick: () => { selected = id === selected ? null : id; draw(); } }, id || '(no lineId)'),
          known ? null : h('span', { class: 'badge bad' }, ' not in trafic.json')),
        h('td', {}, h('input', {
          type: 'text', value: f.props.name ?? '', 'aria-label': 'Name',
          oninput: (e) => { if (e.target.value) f.props.name = e.target.value; else delete f.props.name; edited(f); notify(); },
        })),
        h('td', {}, colorInput(f)),
        h('td', {}, `${countPoints(f.lines)} pts`),
        h('td', {}, h('button', {
          type: 'button', class: 'small danger',
          onclick: () => { s.features.splice(s.features.indexOf(f), 1); draw(); notify(); },
        }, 'Delete'))));
    }
    const missing = [...s.ids].filter(([id]) => !s.features.some((f) => String(f.props.lineId) === id));
    summary.textContent = `${s.features.length} line path(s); ${missing.length} line(s) of trafic.json without a path` +
      (missing.length ? ` (e.g. ${missing.slice(0, 4).map(([, n]) => n || '?').join(', ')})` : '') + '.';
    clear(preview);
    preview.append(drawMap(s.features, selected));
  };

  root.append(
    h('p', { class: 'hint' }, 'The app draws these paths on the service map. A path belongs to a line of trafic.json (lineId). ',
      'Draw or export them with a tool such as ', h('a', { href: 'https://geojson.io', target: '_blank', rel: 'noopener' }, 'geojson.io'),
      ', then import the GeoJSON here: the editor matches each path to a line, simplifies it to about 10 m and checks the result. ',
      'Large networks can be generated with the script described in the README.'),
    importPanel(importBox, draw),
    h('div', { class: 'split' },
      h('div', { class: 'table-wrap' }, summary, h('table', {},
        h('thead', {}, h('tr', {}, ['lineId', 'Name', 'Colour', 'Size', ''].map((t) => h('th', {}, t)))), list)),
      preview),
  );
  draw();
}

function colorInput(f) {
  const text = h('input', { type: 'text', class: 'mono short', value: f.props.color ?? '', placeholder: '#RRGGBB', 'aria-label': 'Colour' });
  const picker = h('input', { type: 'color', value: isColor(f.props.color ?? '') ? f.props.color : '#888888', 'aria-label': 'Colour picker' });
  const set = (v) => { if (v) f.props.color = v; else delete f.props.color; edited(f); notify(); };
  text.addEventListener('input', () => { set(text.value.trim()); if (isColor(text.value.trim())) picker.value = text.value.trim(); });
  picker.addEventListener('input', () => { text.value = picker.value.toUpperCase(); set(text.value); });
  return h('span', { class: 'row-inline' }, picker, text);
}

/** Preview without map tiles: paths on a plain background. */
function drawMap(features, highlight) {
  const pts = features.flatMap((f) => f.lines.flat());
  if (!pts.length) return h('p', { class: 'hint' }, 'No path yet.');
  let minLon = Infinity; let maxLon = -Infinity; let minLat = Infinity; let maxLat = -Infinity;
  for (const [lon, lat] of pts) {
    if (lon < minLon) minLon = lon; if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
  }
  const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
  const w = Math.max((maxLon - minLon) * k, 1e-6);
  const hgt = Math.max(maxLat - minLat, 1e-6);
  const pad = Math.max(w, hgt) * 0.04;
  const x = (lon) => ((lon - minLon) * k).toFixed(5);
  const y = (lat) => ((maxLat - lat)).toFixed(5);
  const paths = features.map((f) => {
    const d = f.lines.map((l) => l.map((p, i) => `${i ? 'L' : 'M'}${x(p[0])} ${y(p[1])}`).join('')).join('');
    const on = !highlight || String(f.props.lineId) === highlight;
    return svg('path', {
      d, fill: 'none', stroke: isColor(f.props.color ?? '') ? f.props.color : '#888888',
      'stroke-width': on && highlight ? 4 : 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      'vector-effect': 'non-scaling-stroke', opacity: on ? 1 : 0.25,
    });
  });
  return svg('svg', { viewBox: `${-pad} ${-pad} ${w + 2 * pad} ${hgt + 2 * pad}`, class: 'map-svg', role: 'img', 'aria-label': 'Preview of the line paths' }, paths);
}

// ---- Import -----------------------------------------------------------------

function importPanel(box, onApplied) {
  const file = h('input', { type: 'file', accept: '.geojson,.json,application/geo+json,application/json', hidden: true });
  const paste = h('textarea', { rows: 4, class: 'wide mono', placeholder: 'or paste GeoJSON here', 'aria-label': 'GeoJSON' });
  const result = h('div');

  const load = (text) => {
    clear(result);
    let parsed;
    try { parsed = parseImport(text); } catch { result.append(h('p', { class: 'err' }, 'This is not valid GeoJSON.')); return; }
    if (!parsed.features.length) { result.append(h('p', { class: 'err' }, 'No line (LineString / MultiLineString) found in this file.')); return; }
    result.append(mapping(parsed, onApplied, () => clear(result)));
  };
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (f) load(await f.text());
  });
  paste.addEventListener('change', () => { if (paste.value.trim()) load(paste.value); });

  box.append(h('section', { class: 'card' },
    h('h3', {}, 'Import paths'),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => file.click() }, 'Import a GeoJSON file…'), file),
    paste, result));
  return box;
}

function mapping({ features, skipped }, onApplied, close) {
  const s = state.shapes;
  const tolerance = h('input', { type: 'number', min: '0', max: '100', step: '1', value: '10', 'aria-label': 'Tolerance in metres' });
  const rows = features.map((f) => {
    const sel = h('select', { 'aria-label': 'Line' }, h('option', { value: '' }, '— skip —'),
      [...s.ids].map(([id, name]) => h('option', { value: id }, `${name || id} (${id})`)));
    sel.value = guessLineId(f.props, s.ids);
    const label = Object.values(f.props).find((v) => typeof v === 'string') || 'path';
    return { f, sel, label };
  });

  const apply = () => {
    const groups = new Map();
    for (const { f, sel } of rows) {
      if (!sel.value) continue;
      groups.set(sel.value, [...(groups.get(sel.value) || []), f]);
    }
    let before = 0; let after = 0;
    for (const [lineId, group] of groups) {
      const lines = group.flatMap((g) => g.lines);
      before += countPoints(lines);
      const simplified = simplifyLines(lines, Number(tolerance.value) || 0);
      after += countPoints(simplified);
      if (!simplified.length) continue;
      const existing = s.features.find((x) => String(x.props.lineId) === lineId);
      const color = group.map((g) => g.props.color || g.props.colour || g.props.stroke).map((c) => (/^[0-9a-f]{6}$/i.test(c || '') ? `#${c}` : c)).find((c) => isColor(c || ''));
      const props = existing ? { ...existing.props } : { lineId, ...(s.ids.get(lineId) ? { name: s.ids.get(lineId) } : {}) };
      props.lineId = lineId;
      if (color && !existing?.props.color) props.color = color.toUpperCase();
      const feature = { props, lines: simplified, raw: null };
      if (existing) s.features[s.features.indexOf(existing)] = feature;
      else s.features.push(feature);
    }
    notify();
    onApplied();
    clear(box);
    box.append(h('p', { class: 'ok' }, `${groups.size} line path(s) imported: ${before} → ${after} points.`));
  };
  const box = h('div');
  append(box,
    h('p', { class: 'hint' }, `${features.length} path(s) found${skipped ? `, ${skipped} other shape(s) ignored` : ''}. Choose the line of each one; paths sent to the same line are merged, and replace its current path.`),
    h('table', {}, h('tbody', {}, rows.map(({ f, sel, label }) => h('tr', {},
      h('td', {}, label), h('td', { class: 'hint' }, `${countPoints(f.lines)} pts`), h('td', {}, sel))))),
    h('div', { class: 'row' }, h('label', {}, 'Simplify to about ', tolerance, ' m'),
      h('button', { type: 'button', class: 'primary', onclick: apply }, 'Apply'),
      h('button', { type: 'button', onclick: close }, 'Cancel')));
  return box;
}
