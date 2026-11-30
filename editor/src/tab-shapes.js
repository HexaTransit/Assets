import { h, svg, clear, append } from './dom.js';
import { icon } from './icons.js';
import { mapEditor } from './map-editor.js';
import { state, loadShapes, notify } from './state.js';
import {
  countPoints, edited, featureLengthKm, guessLineId, isColor, lineLengthKm, parseImport,
  removeSegment, revertFeature, setLinePath, simplifyFeature,
} from './shapes.js';

let selected = null; // lineId being edited (it may have no path yet)
let mapMode = false; // the preview is the map editor of the selected line
let mapEd = null;

function destroyMap() { if (mapEd) { mapEd.destroy(); mapEd = null; } }

const segmentColor = (i) => `hsl(${(i * 67) % 360} 75% 55%)`;
const km = (n) => (n < 10 ? n.toFixed(1) : Math.round(n).toString());

export function renderShapesTab(root, ctx) {
  destroyMap();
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
  const detail = h('div');
  const list = h('tbody');
  const missingBox = h('div');
  const importBox = h('div');
  const summary = h('p', { class: 'hint' });
  const featureOf = (id) => s.features.find((f) => String(f.props.lineId) === String(id));

  const select = (id) => { selected = id === selected ? null : id; draw(); if (selected) detail.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); };

  const drawTable = () => {
    clear(list);
    for (const f of s.features) {
      const id = String(f.props.lineId ?? '');
      const known = s.ids.has(id);
      list.append(h('tr', { class: id === selected ? 'edited' : '' },
        h('td', { class: 'nowrap' }, h('button', { type: 'button', class: 'link mono', title: 'Edit the path of this line', onclick: () => select(id) }, id || '(no lineId)'),
          known ? null : h('span', { class: 'badge bad' }, ' not in trafic.json')),
        h('td', {}, h('input', {
          type: 'text', value: f.props.name ?? '', 'aria-label': 'Name',
          oninput: (e) => { if (e.target.value) f.props.name = e.target.value; else delete f.props.name; edited(f); notify(); },
        })),
        h('td', {}, colorInput(f)),
        h('td', { class: 'nowrap' }, `${countPoints(f.lines)} pts`),
        h('td', { class: 'nowrap' }, h('div', { class: 'row-inline' },
          h('button', { type: 'button', class: 'small', title: 'Edit the path', 'aria-label': 'Edit the path', onclick: () => select(id) }, icon('map', 15)),
          h('button', {
            type: 'button', class: 'small danger', title: 'Delete the path', 'aria-label': 'Delete the path',
            onclick: () => { s.features.splice(s.features.indexOf(f), 1); if (selected === id) selected = null; draw(); notify(); },
          }, icon('trash', 15))))));
    }
    const missing = [...s.ids].filter(([id]) => !featureOf(id));
    summary.textContent = `${s.features.length} line path(s); ${missing.length} line(s) of trafic.json without a path.`;
    drawMissing(missing);
  };

  const drawDetail = () => {
    clear(detail);
    if (selected) detail.append(lineDetail(selected));
  };

  const drawPreview = () => {
    if (!selected) mapMode = false;
    if (mapMode) {
      if (!mapEd || mapEd.lineId !== selected) {
        destroyMap();
        clear(preview);
        mapEd = mapEditor({
          lineId: selected,
          getFeature: () => featureOf(selected),
          createWithSegment: (points) => setLinePath(s.features, selected, [points], { mode: 'append', tolerance: 0, name: s.ids.get(selected) || '' }).feature,
          others: s.features.filter((f) => String(f.props.lineId) !== selected),
          onChange: () => { notify(); drawTable(); drawDetail(); },
        });
        preview.append(mapEd.element);
        mapEd.start();
      } else mapEd.refresh();
      return;
    }
    destroyMap();
    clear(preview);
    preview.append(drawMap(s.features, selected));
  };

  const draw = () => { drawTable(); drawPreview(); drawDetail(); };

  const drawMissing = (missing) => {
    clear(missingBox);
    if (!missing.length) return;
    missingBox.append(h('details', { class: 'card' },
      h('summary', {}, `${missing.length} line(s) without a path`),
      h('ul', { class: 'plain' }, missing.map(([id, name]) => h('li', {},
        `${name || '?'} `, h('code', {}, id), ' ',
        h('button', { type: 'button', class: 'small', onclick: () => { selected = id; draw(); detail.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); } },
          icon('plus', 14), 'Add a path'))))));
  };

  /** The editor of one line: segments, replace / add a path, simplify, revert. */
  const lineDetail = (id) => {
    const f = featureOf(id);
    const name = f?.props.name || s.ids.get(id) || id;
    const status = h('p', { class: 'hint', role: 'status' });
    const tolerance = h('input', { type: 'number', min: '0', max: '100', step: '1', value: '10', 'aria-label': 'Tolerance in metres', class: 'short' });
    const paste = h('textarea', { rows: 3, class: 'wide mono', placeholder: 'Paste GeoJSON here', 'aria-label': 'GeoJSON for this line' });
    const file = h('input', { type: 'file', accept: '.geojson,.json,application/geo+json,application/json', hidden: true });
    let mode = 'replace';

    const applyText = (text) => {
      let parsed;
      try { parsed = parseImport(text); } catch { status.textContent = 'This is not valid GeoJSON.'; return; }
      if (!parsed.features.length) { status.textContent = 'No line (LineString / MultiLineString) found.'; return; }
      const color = parsed.features.map((x) => x.props.color || x.props.colour || x.props.stroke)
        .map((c) => (/^[0-9a-f]{6}$/i.test(c || '') ? `#${c}` : c)).find((c) => isColor(c || ''));
      const out = setLinePath(s.features, id, parsed.features.flatMap((x) => x.lines),
        { mode, tolerance: Number(tolerance.value) || 0, name: s.ids.get(id) || '', color });
      if (out.error) { status.textContent = out.error; return; }
      notify();
      draw();
      detail.querySelector('[role=status]').textContent = `${mode === 'append' ? 'Added' : 'Path replaced'}: ${out.before} → ${out.after} points.`;
    };
    file.addEventListener('change', async () => {
      const chosen = file.files[0];
      file.value = '';
      if (chosen) applyText(await chosen.text());
    });
    const pick = (m) => { mode = m; file.click(); };

    const segments = f ? h('ul', { class: 'plain segments' }, f.lines.map((l, i) => h('li', {},
      h('span', { class: 'swatch', style: `background:${segmentColor(i)};color:#000` }, String(i + 1)),
      ` ${l.length} pts · ${km(lineLengthKm(l))} km `,
      mapMode ? h('button', { type: 'button', class: 'small', onclick: () => mapEd?.setActive(i) }, icon('map', 13), 'Edit points') : null,
      f.lines.length > 1
        ? h('button', { type: 'button', class: 'small danger', onclick: () => { removeSegment(f, i); notify(); draw(); } }, icon('trash', 13), 'Remove')
        : null))) : null;

    return h('section', { class: 'card' },
      h('h3', {}, `${name} `, h('code', {}, id)),
      f
        ? h('p', { class: 'hint' }, `${f.lines.length} segment(s) · ${countPoints(f.lines)} points · ${km(featureLengthKm(f))} km`
          + (f.raw === null && f.base ? ' · edited' : ''))
        : h('p', { class: 'hint' }, 'This line has no path yet: import one below.'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: mapMode ? '' : 'primary', onclick: () => { mapMode = !mapMode; draw(); } },
          icon('map', 16), mapMode ? 'Back to the overview' : 'Edit points on a map')),
      segments,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: mapMode ? '' : 'primary', onclick: () => pick('replace') }, icon('upload', 16), f ? 'Replace the path…' : 'Import a path…'),
        f ? h('button', { type: 'button', onclick: () => pick('append') }, icon('plus', 16), 'Add segments…') : null, file),
      h('div', { class: 'row' },
        h('label', {}, 'Simplify to about ', tolerance, ' m'),
        f ? h('button', {
          type: 'button',
          onclick: () => {
            const out = simplifyFeature(f, Number(tolerance.value) || 0);
            notify();
            draw();
            detail.querySelector('[role=status]').textContent = `Simplified: ${out.before} → ${out.after} points.`;
          },
        }, 'Simplify the current path') : null),
      h('details', {}, h('summary', {}, 'or paste GeoJSON'),
        paste,
        h('div', { class: 'row' },
          h('button', { type: 'button', onclick: () => { mode = 'replace'; if (paste.value.trim()) applyText(paste.value); } }, f ? 'Replace with this' : 'Use this'),
          f ? h('button', { type: 'button', onclick: () => { mode = 'append'; if (paste.value.trim()) applyText(paste.value); } }, 'Add as segments') : null)),
      status,
      h('div', { class: 'row' },
        f && f.base ? h('button', {
          type: 'button',
          onclick: () => { revertFeature(f); notify(); draw(); detail.querySelector('[role=status]').textContent = 'Back to the path of the repository.'; },
        }, icon('undo', 15), 'Revert this line') : null,
        f ? h('button', {
          type: 'button', class: 'danger',
          onclick: () => { s.features.splice(s.features.indexOf(f), 1); selected = null; notify(); draw(); },
        }, icon('trash', 15), 'Remove its path') : null,
        h('button', { type: 'button', class: 'ghost', onclick: () => { selected = null; draw(); } }, icon('x', 15), 'Close')));
  };

  root.append(
    h('p', { class: 'hint' }, 'The app draws these paths on the service map. A path belongs to a line of trafic.json (lineId). ',
      'Click a line to edit its path (replace it, add or remove segments, simplify it, revert it), or import several at once. ',
      'Draw or export paths with a tool such as ', h('a', { href: 'https://geojson.io', target: '_blank', rel: 'noopener' }, 'geojson.io'),
      '. Large networks can be generated with the script described in the README.'),
    importPanel(importBox, draw),
    h('div', { class: 'split' },
      h('div', {}, h('div', { class: 'table-wrap' }, summary, h('table', {},
        h('thead', {}, h('tr', {}, ['lineId', 'Name', 'Colour', 'Size', ''].map((t) => h('th', {}, t)))), list)),
      missingBox),
      h('div', { class: 'side' }, preview, detail)),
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

/**
 * Preview without map tiles. With a line selected, only that line is drawn (zoomed), each of its
 * segments in its own colour, matching the numbers of the segment list.
 */
function drawMap(features, highlight) {
  const one = highlight ? features.find((f) => String(f.props.lineId) === highlight) : null;
  const shown = one ? [one] : features;
  const pts = shown.flatMap((f) => f.lines.flat());
  if (!pts.length) return h('p', { class: 'hint' }, highlight ? 'This line has no path yet.' : 'No path yet.');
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
  const d = (l) => l.map((p, i) => `${i ? 'L' : 'M'}${x(p[0])} ${y(p[1])}`).join('');
  const paths = one
    ? one.lines.map((l, i) => svg('path', {
      d: d(l), fill: 'none', stroke: segmentColor(i), 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke',
    }))
    : shown.map((f) => svg('path', {
      d: f.lines.map(d).join(''), fill: 'none', stroke: isColor(f.props.color ?? '') ? f.props.color : '#888888',
      'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke',
    }));
  return svg('svg', { viewBox: `${-pad} ${-pad} ${w + 2 * pad} ${hgt + 2 * pad}`, class: 'map-svg', role: 'img', 'aria-label': one ? 'Path of the selected line' : 'Preview of the line paths' }, paths);
}

// ---- Import of several lines ------------------------------------------------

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

  box.append(h('details', { class: 'card' },
    h('summary', {}, 'Import the paths of several lines at once'),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => file.click() }, icon('upload', 16), 'Import a GeoJSON file…'), file),
    paste, result));
  return box;
}

function mapping({ features, skipped }, onApplied, close) {
  const s = state.shapes;
  const tolerance = h('input', { type: 'number', min: '0', max: '100', step: '1', value: '10', 'aria-label': 'Tolerance in metres', class: 'short' });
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
    let before = 0; let after = 0; let done = 0;
    for (const [lineId, group] of groups) {
      const color = group.map((g) => g.props.color || g.props.colour || g.props.stroke)
        .map((c) => (/^[0-9a-f]{6}$/i.test(c || '') ? `#${c}` : c)).find((c) => isColor(c || ''));
      const out = setLinePath(s.features, lineId, group.flatMap((g) => g.lines),
        { mode: 'replace', tolerance: Number(tolerance.value) || 0, name: s.ids.get(lineId) || '', color });
      before += out.before; after += out.after;
      if (!out.error) done++;
    }
    notify();
    onApplied();
    clear(box);
    box.append(h('p', { class: 'ok' }, `${done} line path(s) imported: ${before} → ${after} points.`));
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
