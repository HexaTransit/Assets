import { h, svg, clear, append } from './dom.js';
import { icon } from './icons.js';
import { mapEditor, segmentColor } from './map-editor.js';
import { state, loadShapes, notify } from './state.js';
import { lineIdsOf } from './groups.js';
import { setRoute, takeRouteLine } from './route.js';
import {
  countPoints, edited, featureChanged, featureLengthKm, guessLineId, isColor, lineLengthKm, parseImport,
  removeSegment, revertFeature, setLinePath, simplifyFeature,
} from './shapes.js';
import { applyGenerated, fetchFeedShapes, fileShapes, generateSingleLinePath, linesToDraw, mergeFound, modesOf, TOLERANCE_M } from './shapes-gen.js';
import { feedUrl } from './transitous.js';
import { CONFIG } from '../config.js';

let selected = null;  // lineId being edited (it may have no path yet)
let mapMode = false;  // the visual is the map editor of the selected line
let mapEd = null;
let activeSeg = 0;    // segment highlighted in the chips and edited on the map
let filterText = '';

function destroyMap() { if (mapEd) { mapEd.destroy(); mapEd = null; } }

const km = (n) => (n < 10 ? n.toFixed(1) : Math.round(n).toString());
const norm = (v) => String(v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function renderShapesTab(root, ctx) {
  destroyMap();
  clear(root);
  if (!state.net) { root.append(h('p', { class: 'hint' }, 'Choose a network first.')); return; }
  const s = state.shapes;
  root.append(h('h2', {}, `Line paths of ${state.net.id}`));

  if (state.net.isNew && !state.trafic) {
    root.append(h('p', { class: 'hint' }, 'Paths belong to the lines of the alerts page: add the network to it in Browse (settings), list its lines in the Alerts tab, then come back.'));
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
  if (s.traficText === null && !(state.net.isNew && state.trafic)) {
    root.append(h('p', { class: 'hint' }, 'This network has no trafic.json: paths are attached to the lines it lists.'));
    return;
  }
  if (state.groups) s.ids = lineIdsOf(state.groups); // lines added or renamed in the Alerts tab

  const featureOf = (id) => s.features.find((f) => String(f.props.lineId) === String(id));
  const feeds = state.feeds || [];
  const routed = takeRouteLine();
  if (routed) { selected = routed; activeSeg = 0; mapMode = false; }
  const summary = h('p', { class: 'list-summary' });
  const list = h('tbody');
  const missingBox = h('div');
  const importBox = h('div');
  const generateBox = h('div');
  const headHost = h('div');
  const switchHost = h('div');
  const visualHost = h('div', { class: 'le-visual' });
  const segmentsHost = h('div');
  const toolsHost = h('div');
  const filter = h('input', {
    type: 'search', placeholder: 'Filter the lines…', value: filterText, 'aria-label': 'Filter the lines',
    oninput: (e) => { filterText = e.target.value; drawTable(); },
  });

  const select = (id) => {
    selected = id === selected ? null : id;
    activeSeg = 0;
    setRoute({ line: selected });
    draw();
    if (selected) editorCard.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  };

  // ---- The list of the lines ----
  const drawTable = () => {
    clear(list);
    const q = norm(filterText);
    for (const f of s.features) {
      const id = String(f.props.lineId ?? '');
      const known = s.ids.has(id);
      if (q && !norm(`${f.props.name ?? ''} ${id}`).includes(q)) continue;
      list.append(h('tr', { class: id === selected ? 'selected' : '' },
        h('td', { class: 'cell-line' },
          h('input', {
            type: 'text', value: f.props.name ?? '', 'aria-label': 'Name', class: 'bare', placeholder: '(no name)',
            oninput: (e) => { if (e.target.value) f.props.name = e.target.value; else delete f.props.name; edited(f); notify(); },
          }),
          h('div', { class: 'idline' }, h('button', { type: 'button', class: 'link mono', title: 'Edit the path of this line', onclick: () => select(id) }, id || '(no lineId)'),
            h('span', { class: 'muted nowrap' }, `${countPoints(f.lines)} pts`),
            known ? null : h('span', { class: 'badge bad' }, 'not in trafic.json'),
            featureChanged(f) ? h('span', { class: 'pill edited' }, 'edited') : null)),
        h('td', {}, colorInput(f)),
        h('td', { class: 'nowrap' }, h('div', { class: 'row-inline' },
          h('button', { type: 'button', class: id === selected ? 'small primary' : 'small', title: 'Edit the path', 'aria-label': 'Edit the path', onclick: () => select(id) }, icon('map', 15)),
          h('button', {
            type: 'button', class: 'small danger', title: 'Delete the path', 'aria-label': 'Delete the path',
            onclick: () => { s.features.splice(s.features.indexOf(f), 1); if (selected === id) { selected = null; mapMode = false; } draw(); notify(); },
          }, icon('trash', 15))))));
    }
    const missing = [...s.ids].filter(([id]) => !featureOf(id));
    summary.textContent = `${s.features.length} line path(s) · ${missing.length} line(s) of trafic.json without a path`;
    drawMissing(missing);
  };

  const drawMissing = (missing) => {
    clear(missingBox);
    if (!missing.length) return;
    missingBox.append(h('details', { class: 'missing' },
      h('summary', {}, `${missing.length} line(s) without a path`),
      h('ul', { class: 'plain' }, missing.map(([id, name]) => {
        const status = h('span', { class: 'missing-status', role: 'status', hidden: true });
        const report = (text, error = false) => {
          status.textContent = text;
          status.hidden = !text;
          status.classList.toggle('err', error);
        };
        return h('li', {},
        h('span', { class: 'missing-line' }, `${name || '?'} `, h('code', {}, id), status),
        h('span', { class: 'missing-actions' },
          h('button', { type: 'button', class: 'small missing-add', title: 'Edit manually',
            onclick: () => { selected = id; activeSeg = 0; draw(); editorCard.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); } },
            icon('plus', 14), 'Add'),
          feeds.length ? h('button', { type: 'button', class: 'small ghost missing-generate', title: 'Generate from GTFS',
              onclick: async (e) => { generateLinePath(e.currentTarget, id, report); } },
            icon('download', 14)) : null));
      }))));
  };

  const generateLinePath = async (btn, lineId, report) => {
    if (!feeds.length) return;
    btn.disabled = true;
    report('Generating…');
    try {
      const out = await generateSingleLinePath(lineId, feeds);
      const color = out.color || '';
      setLinePath(s.features, lineId, out.path, { mode: 'replace', tolerance: TOLERANCE_M, name: s.ids.get(lineId) || '', color });
      notify();
      draw();
    } catch (e) {
      report(e.message || 'Generation failed', true);
      btn.disabled = false;
    }
  };

  // ---- The editor of the selected line ----
  const drawVisual = () => {
    if (!selected) mapMode = false;
    if (mapMode) {
      if (!mapEd || mapEd.lineId !== selected) {
        destroyMap();
        clear(visualHost);
        mapEd = mapEditor({
          lineId: selected,
          getFeature: () => featureOf(selected),
          createWithSegment: (points) => setLinePath(s.features, selected, [points], { mode: 'append', tolerance: 0, name: s.ids.get(selected) || '' }).feature,
          others: s.features.filter((f) => String(f.props.lineId) !== selected),
          onChange: () => { notify(); drawTable(); drawPanel(); },
          onActive: (i) => { activeSeg = i; drawPanel(); },
        });
        visualHost.append(mapEd.element);
        mapEd.start();
        mapEd.setActive(activeSeg, { fit: false, silent: true });
      } else mapEd.refresh();
      return;
    }
    destroyMap();
    clear(visualHost);
    visualHost.append(drawMap(s.features, selected, activeSeg));
  };

  const drawPanel = () => {
    const f = selected ? featureOf(selected) : null;
    clear(headHost); clear(switchHost); clear(segmentsHost); clear(toolsHost);
    if (!selected) {
      headHost.append(h('div', { class: 'le-head' }, h('div', {}, h('h3', {}, 'Overview'),
        h('p', { class: 'hint' }, 'Pick a line in the list to edit its path.'))));
      return;
    }
    const name = f?.props.name || s.ids.get(selected) || selected;
    headHost.append(h('div', { class: 'le-head' },
      h('div', {},
        h('h3', {}, name, ' ', h('code', {}, selected)),
        h('div', { class: 'stats' },
          f ? [h('span', { class: 'pill' }, `${f.lines.length} segment${f.lines.length === 1 ? '' : 's'}`),
            h('span', { class: 'pill' }, `${countPoints(f.lines)} points`),
            h('span', { class: 'pill' }, `${km(featureLengthKm(f))} km`),
            featureChanged(f) ? h('span', { class: 'pill edited' }, 'edited') : null]
            : h('span', { class: 'pill warn' }, 'no path yet'))),
      h('button', { type: 'button', class: 'small ghost', 'aria-label': 'Close the editor', title: 'Close', onclick: () => { selected = null; mapMode = false; draw(); } }, icon('x', 16))));

    switchHost.append(h('div', { class: 'seg-switch', role: 'tablist', 'aria-label': 'View' },
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(!mapMode), class: mapMode ? '' : 'on', onclick: () => { if (mapMode) { mapMode = false; draw(); } } }, icon('list', 15), 'Overview'),
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(mapMode), class: mapMode ? 'on' : '', onclick: () => { if (!mapMode) { mapMode = true; draw(); } } }, icon('pencil', 15), 'Edit points on a map')));

    if (f) {
      segmentsHost.append(h('div', { class: 'chips', 'aria-label': 'Segments' }, f.lines.map((l, i) => h('div', { class: `chip-seg${i === activeSeg ? ' active' : ''}` },
        h('button', {
          type: 'button', class: 'chip-main', title: 'Show this segment',
          onclick: () => { activeSeg = i; if (mapMode) mapEd?.setActive(i); else { mapMode = true; draw(); } drawPanel(); },
        }, h('span', { class: 'dot', style: `background:${segmentColor(i)}` }), `${i + 1} · ${l.length} pts · ${km(lineLengthKm(l))} km`),
        f.lines.length > 1 ? h('button', {
          type: 'button', class: 'chip-x', 'aria-label': `Remove segment ${i + 1}`, title: 'Remove this segment',
          onclick: () => { removeSegment(f, i); if (activeSeg >= f.lines.length) activeSeg = 0; notify(); draw(); },
        }, icon('x', 13)) : null))));
    }
    toolsHost.append(tools(f));
  };

  const tools = (f) => {
    const status = h('p', { class: 'hint tool-status', role: 'status' });
    const tolerance = h('input', { type: 'number', min: '0', max: '100', step: '1', value: '10', 'aria-label': 'Tolerance in metres', class: 'tol' });
    const paste = h('textarea', { rows: 3, class: 'wide mono', placeholder: 'Paste GeoJSON here', 'aria-label': 'GeoJSON for this line' });
    const file = h('input', { type: 'file', accept: '.geojson,.json,application/geo+json,application/json', hidden: true });
    let mode = 'replace';
    const say = (text, error = false) => {
      const el = toolsHost.querySelector('[role=status]');
      if (el) { el.textContent = text; el.classList.toggle('err', error); }
    };

    const applyText = (text) => {
      let parsed;
      try { parsed = parseImport(text); } catch { status.textContent = 'This is not valid GeoJSON.'; return; }
      if (!parsed.features.length) { status.textContent = 'No line (LineString / MultiLineString) found.'; return; }
      const color = parsed.features.map((x) => x.props.color || x.props.colour || x.props.stroke)
        .map((c) => (/^[0-9a-f]{6}$/i.test(c || '') ? `#${c}` : c)).find((c) => isColor(c || ''));
      const out = setLinePath(s.features, selected, parsed.features.flatMap((x) => x.lines),
        { mode, tolerance: Number(tolerance.value) || 0, name: s.ids.get(selected) || '', color });
      if (out.error) { status.textContent = out.error; return; }
      notify();
      draw();
      say(`${mode === 'append' ? 'Segments added' : 'Path replaced'}: ${out.before} → ${out.after} points.`);
    };
    file.addEventListener('change', async () => {
      const chosen = file.files[0];
      file.value = '';
      if (chosen) applyText(await chosen.text());
    });
    const pick = (m) => { mode = m; file.click(); };

    return h('div', { class: 'tools' },
      h('div', { class: 'tool-group' },
        h('h4', {}, 'Replace or extend the path'),
        h('div', { class: 'row' },
          h('button', { type: 'button', onclick: () => pick('replace') }, icon('upload', 16), f ? 'Replace the path…' : 'Import a path…'),
          f ? h('button', { type: 'button', onclick: () => pick('append') }, icon('plus', 16), 'Add segments…') : null, file,
          feeds.length ? h('button', { type: 'button', class: 'primary small', title: 'Generate path from the GTFS feed',
              onclick: async (e) => { generateLinePath(e.currentTarget, selected, (text, error) => say(text, error)); } },
            icon('download', 16), 'Generate') : null),
        h('details', {}, h('summary', {}, 'or paste GeoJSON'),
          paste,
          h('div', { class: 'row' },
            h('button', { type: 'button', onclick: () => { mode = 'replace'; if (paste.value.trim()) applyText(paste.value); } }, f ? 'Replace with this' : 'Use this'),
            f ? h('button', { type: 'button', onclick: () => { mode = 'append'; if (paste.value.trim()) applyText(paste.value); } }, 'Add as segments') : null))),
      f ? h('div', { class: 'tool-group' },
        h('h4', {}, 'Simplify'),
        h('div', { class: 'row nowrap' },
          h('span', { class: 'field-inline' }, 'Tolerance', tolerance, 'm'),
          h('button', {
            type: 'button',
            onclick: () => { const out = simplifyFeature(f, Number(tolerance.value) || 0); notify(); draw(); say(`Simplified: ${out.before} → ${out.after} points.`); },
          }, 'Simplify the current path'))) : null,
      status,
      f ? h('div', { class: 'tool-group danger-zone' },
        f.base && featureChanged(f) ? h('button', {
          type: 'button',
          onclick: () => { revertFeature(f); activeSeg = 0; notify(); draw(); say('Back to the path of the repository.'); },
        }, icon('undo', 15), 'Revert this line') : null,
        h('button', {
          type: 'button', class: 'danger',
          onclick: () => { s.features.splice(s.features.indexOf(f), 1); selected = null; mapMode = false; notify(); draw(); },
        }, icon('trash', 15), 'Remove its path')) : null);
  };

  const editorCard = h('section', { class: 'card line-editor' }, headHost, switchHost, visualHost, segmentsHost, toolsHost);
  const draw = () => { drawTable(); drawVisual(); drawPanel(); };

  root.append(
    h('p', { class: 'hint' }, 'The app draws these paths on the service map. A path belongs to a line of trafic.json (lineId). ',
      'Pick a line to edit its path on a map, replace it, add or remove segments, simplify it or revert it; or import several lines at once. ',
      'Draw or export paths with a tool such as ', h('a', { href: 'https://geojson.io', target: '_blank', rel: 'noopener' }, 'geojson.io'),
      '. The paths of a whole network can be generated from its GTFS.'),
    generatePanel(generateBox, draw),
    importPanel(importBox, draw),
    h('div', { class: 'split shapes-layout' },
      h('div', { class: 'list-col' },
        h('div', { class: 'list-head' }, h('div', { class: 'search' }, icon('search'), filter), summary),
        h('div', { class: 'table-wrap scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Line', 'Colour', ''].map((t) => h('th', {}, t)))), list)),
        missingBox),
      h('aside', { class: 'editor-col' }, editorCard)),
  );
  draw();
}

function colorInput(f) {
  const text = h('input', { type: 'text', class: 'mono short bare', value: f.props.color ?? '', placeholder: '#RRGGBB', 'aria-label': 'Colour' });
  const picker = h('input', { type: 'color', value: isColor(f.props.color ?? '') ? f.props.color : '#888888', 'aria-label': 'Colour picker' });
  const set = (v) => { if (v) f.props.color = v; else delete f.props.color; edited(f); notify(); };
  text.addEventListener('input', () => { set(text.value.trim()); if (isColor(text.value.trim())) picker.value = text.value.trim(); });
  picker.addEventListener('input', () => { text.value = picker.value.toUpperCase(); set(text.value); });
  return h('span', { class: 'row-inline' }, picker, text);
}

/**
 * Overview without map tiles. With a line selected, only that line is drawn (zoomed), each of its
 * segments in its own colour, matching the chips below it.
 */
function drawMap(features, highlight, active) {
  const one = highlight ? features.find((f) => String(f.props.lineId) === highlight) : null;
  const shown = one ? [one] : features;
  const pts = shown.flatMap((f) => f.lines.flat());
  if (!pts.length) return h('div', { class: 'empty' }, highlight ? 'This line has no path yet. Import one, or draw it on the map.' : 'No path yet.');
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
      d: d(l), fill: 'none', stroke: segmentColor(i), 'stroke-width': i === active ? 5 : 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke',
    }))
    : shown.map((f) => svg('path', {
      d: f.lines.map(d).join(''), fill: 'none', stroke: isColor(f.props.color ?? '') ? f.props.color : '#888888',
      'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke',
    }));
  return svg('svg', { viewBox: `${-pad} ${-pad} ${w + 2 * pad} ${hgt + 2 * pad}`, class: 'map-svg', role: 'img', 'aria-label': one ? 'Path of the selected line' : 'Preview of the line paths' }, paths);
}

// ---- Generation from the GTFS (port of generate_line_shapes.py) ---------------

function generatePanel(box, onApplied) {
  const s = state.shapes;
  const feeds = state.feeds || [];
  const groups = state.groups;
  const modes = groups ? modesOf(groups).filter(([, n]) => n) : [];
  const checks = new Map(modes.map(([mode]) => [mode, h('input', { type: 'checkbox', checked: mode !== 'bus' })]));
  // By default only the lines that already have a path: the contributor may have removed some on purpose
  const addMissing = h('input', { type: 'checkbox', checked: !s.features.length });
  const modesRow = h('span', { class: 'row-inline' });
  const status = h('p', { class: 'hint', role: 'status' });
  const result = h('div');
  const found = new Map();  // lineId -> {color, shapes}: raw shapes of the feeds read so far
  let failures = [];        // [{feed, message, url}]
  let notes = [];
  let busy = false;

  const wanted = () => {
    const existing = new Set(s.features.map((f) => String(f.props.lineId)));
    if (!groups) return new Map([...s.ids].filter(([id]) => existing.has(id) || addMissing.checked));
    const skip = new Set(modes.map(([m]) => m).filter((m) => !checks.get(m).checked));
    return linesToDraw(groups, { existing, addMissing: addMissing.checked, skip });
  };
  const syncModes = () => {
    for (const c of checks.values()) c.disabled = !addMissing.checked;
    modesRow.classList.toggle('muted', !addMissing.checked);
  };
  addMissing.addEventListener('change', syncModes);
  const say = (text) => { status.textContent = text; };

  const fromFiles = async (files) => {
    const lines = wanted();
    for (const file of files) {
      say(`Reading ${file.name}…`);
      try {
        const out = await fileShapes(file, lines.keys());
        if (!out.hasShapes) notes.push(`${file.name}: no shapes.txt in this GTFS.`);
        mergeFound(found, out);
      } catch (e) { notes.push(`${file.name}: ${e.message}.`); }
    }
    say('');
    showResult();
  };
  const filePicker = (label, onPick) => {
    const input = h('input', { type: 'file', accept: '.zip,application/zip', multiple: true, hidden: true });
    input.addEventListener('change', () => { const files = [...input.files]; input.value = ''; if (files.length) onPick(files); });
    return [h('button', { type: 'button', class: 'small', onclick: () => input.click() }, icon('upload', 15), label), input];
  };

  const generate = async () => {
    if (busy) return;
    const lines = wanted();
    if (!lines.size) { say('No line to draw: tick “Also draw the lines without a path” and at least one mode.'); return; }
    busy = true;
    found.clear(); failures = []; notes = [];
    clear(result);
    for (const feed of feeds) {
      say(`Downloading the GTFS of ${feed} on the server (up to a few minutes for a large feed)…`);
      try {
        const out = await fetchFeedShapes(CONFIG.gtfsShapesUrl, feed, lines.keys());
        if (!out.hasShapes) notes.push(`${feed}: this GTFS has no shapes.txt, it cannot give any path.`);
        mergeFound(found, out);
      } catch (e) {
        failures.push({ feed, message: e.message, url: e.url ?? await feedUrl(feed).catch(() => null) });
      }
    }
    busy = false;
    say('');
    showResult();
  };

  const showResult = () => {
    clear(result);
    const lines = wanted();
    const hits = [...lines.keys()].filter((id) => found.has(id));
    const missing = [...lines].filter(([id]) => !found.has(id));
    for (const f of failures) {
      result.append(h('div', { class: 'card warn' },
        h('p', {}, h('strong', {}, f.feed), `: ${f.message}.`),
        h('p', { class: 'hint' }, f.url
          ? ['Download ', h('a', { href: f.url, target: '_blank', rel: 'noopener' }, 'its GTFS'), ' and choose the .zip here; it is read in your browser.']
          : 'Choose its GTFS (.zip) from your computer; it is read in your browser.'),
        h('div', { class: 'row' }, filePicker('Choose the GTFS…', async (files) => {
          failures = failures.filter((x) => x !== f);
          await fromFiles(files);
        }))));
    }
    for (const n of notes) result.append(h('p', { class: 'hint' }, n));
    if (!hits.length) {
      if (!failures.length) result.append(h('p', { class: 'err' }, 'No path found for the lines to draw: their lineId must be the route_id of the GTFS.'));
      return;
    }
    result.append(
      h('p', {}, `Paths found for ${hits.length} of ${lines.size} line(s).`),
      missing.length ? h('details', { class: 'missing' },
        h('summary', {}, `${missing.length} line(s) not found: they keep their current path`),
        h('ul', { class: 'plain' }, missing.map(([id, name]) => h('li', {}, `${name || '?'} `, h('code', {}, id))))) : null,
      h('div', { class: 'row' },
        h('button', {
          type: 'button', class: 'primary',
          onclick: async (e) => {
            e.target.disabled = true;
            const out = await applyGenerated(s.features, lines, found, (n) => say(`Cleaning the paths… ${n}/${hits.length}`));
            notify();
            onApplied();
            say('');
            clear(result);
            result.append(h('p', { class: 'ok' }, `${out.done.length} line path(s) generated (${out.points} points). Check them below: “Revert this line” gives a line its path of the repository back.`));
          },
        }, `Replace ${hits.length} line path(s)`),
        h('button', { type: 'button', onclick: () => { found.clear(); failures = []; notes = []; clear(result); } }, 'Cancel')));
  };

  box.append(h('details', { class: 'card' },
    h('summary', {}, 'Generate the paths from the GTFS of the network'),
    h('p', { class: 'hint' }, 'Draws the lines with the shapes (shapes.txt) of their trips in the GTFS, matched by lineId = route_id, ',
      'merged and simplified like generate_line_shapes.py. The lines that already have a path are redrawn; a line you removed stays out. ',
      'Lines that are not found keep their current path.'),
    h('div', { class: 'row' },
      h('label', { class: 'field-inline' }, addMissing, `Also draw the lines without a path${modes.length ? ', of the modes:' : ''}`),
      modes.length ? append(modesRow,
        modes.map(([mode, n]) => h('label', { class: 'field-inline' }, checks.get(mode), `${mode || '(no icon)'} (${n})`)),
        h('span', { class: 'hint' }, 'Buses would clutter the map.')) : null),
    h('div', { class: 'row' },
      feeds.length
        ? h('button', { type: 'button', class: 'primary', onclick: generate }, icon('download', 16), `Generate from ${feeds.length === 1 ? 'the Transitous feed' : `the ${feeds.length} Transitous feeds`}`)
        : h('span', { class: 'hint' }, 'This network has no Transitous feed (transitous.json).'),
      filePicker(feeds.length ? 'or use GTFS files (.zip)…' : 'Use GTFS files (.zip)…', (files) => { found.clear(); failures = []; notes = []; fromFiles(files); })),
    status, result));
  syncModes();
  return box;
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
  const tolerance = h('input', { type: 'number', min: '0', max: '100', step: '1', value: '10', 'aria-label': 'Tolerance in metres', class: 'tol' });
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
    h('div', { class: 'row' }, h('span', { class: 'field-inline' }, 'Simplify to about', tolerance, 'm'),
      h('button', { type: 'button', class: 'primary', onclick: apply }, 'Apply'),
      h('button', { type: 'button', onclick: close }, 'Cancel')));
  return box;
}
