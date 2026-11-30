// Point editor on a map (Leaflet, vendored in editor/vendor/leaflet, tiles from CONFIG.tiles).
// Drag a point to move it, click or drag a small handle between two points to add one, right-click
// (or Alt-click, or double-click) a point to delete it, draw a new segment, undo / redo.

import { CONFIG } from '../config.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { addSegment, createHistory, deleteVertex, insertVertex, isColor, moveVertex } from './shapes.js';

export const segmentColor = (i) => `hsl(${(i * 67) % 360} 75% 45%)`;
const MAX_HANDLES = 600; // points drawn as handles at once (the others need a closer zoom)
const MIN_GAP = 14;      // pixels between two point handles: a closer zoom shows the points in between
const MID_GAP = 30;      // pixels between two points to offer a handle that adds one

const latlngs = (line) => line.map(([lon, lat]) => [lat, lon]);

/**
 * @param {object} o
 * @param {string} o.lineId
 * @param {() => object|undefined} o.getFeature  current feature of the line (undefined while it has no path)
 * @param {(points:number[][]) => object} o.createWithSegment  creates the feature from a first drawn segment
 * @param {object[]} o.others  the features of the other lines (shown faintly)
 * @param {() => void} o.onChange  called after each committed edit
 * @param {(index:number) => void} [o.onActive]  called when the segment being edited changes
 */
export function mapEditor({ lineId, getFeature, createWithSegment, others, onChange, onActive }) {
  const L = globalThis.L;
  const element = h('div', { class: 'map-editor' });
  if (!L) {
    element.append(h('p', { class: 'err' }, 'The map library could not be loaded (a browser extension may be filtering the editor’s files).'));
    return { element, lineId, start() {}, refresh() {}, setActive() {}, destroy() {} };
  }

  const undoBtn = h('button', { type: 'button', class: 'tool-btn', 'aria-label': 'Undo', title: 'Undo (Ctrl+Z)' }, icon('undo', 16));
  const redoBtn = h('button', { type: 'button', class: 'tool-btn', 'aria-label': 'Redo', title: 'Redo (Ctrl+Y)' }, icon('redo', 16));
  const drawBtn = h('button', { type: 'button', class: 'tool-btn', title: 'Click the map to add points, double-click or Enter to finish' });
  const cancelBtn = h('button', { type: 'button', class: 'tool-btn', hidden: true }, 'Cancel');
  const fitBtn = h('button', { type: 'button', class: 'tool-btn', 'aria-label': 'Fit the line', title: 'Fit the line in the view' }, icon('maximize', 16));
  const othersBox = h('input', { type: 'checkbox', checked: true });
  const status = h('span', { class: 'map-status', role: 'status' });
  const canvas = h('div', { class: 'map-canvas' });
  element.append(
    h('div', { class: 'map-toolbar' },
      h('div', { class: 'btn-group' }, undoBtn, redoBtn),
      drawBtn, cancelBtn, fitBtn,
      h('label', { class: 'switch' }, othersBox, h('span', {}, 'Other lines'))),
    canvas,
    h('div', { class: 'map-footer' }, status,
      h('span', { class: 'hint' }, 'Drag a point to move it · click a handle to add one · right-click a point to delete it')));

  let map; let contextLayer; let segLayer; let handleLayer; let drawLayer;
  let activeSeg = 0;
  let history = null; let historyOf = null;
  let drawing = null; // {points}
  let svgRenderer; let canvasRenderer;
  let destroyed = false;

  const feature = () => getFeature();
  const hist = () => {
    const f = feature();
    if (!f) return null;
    if (historyOf !== f) { history = createHistory(f); historyOf = f; }
    return history;
  };

  const updateButtons = () => {
    const hs = history && historyOf === feature() ? history : null;
    undoBtn.disabled = !hs?.canUndo;
    redoBtn.disabled = !hs?.canRedo;
    drawBtn.textContent = '';
    drawBtn.append(icon('pencil', 16), drawing ? 'Finish the segment' : 'Draw a segment');
    cancelBtn.hidden = !drawing;
    canvas.classList.toggle('drawing', Boolean(drawing));
    const f = feature();
    status.textContent = drawing ? `Drawing: ${drawing.points.length} point(s)`
      : f && f.lines[activeSeg] ? `Segment ${activeSeg + 1} of ${f.lines.length} · ${f.lines[activeSeg].length} points` : 'No segment yet: draw one';
  };

  const committed = () => { onChange(); renderSegments(); renderHandles(); updateButtons(); };

  function renderContext() {
    contextLayer.clearLayers();
    if (!othersBox.checked) return;
    for (const o of others) {
      L.polyline(o.lines.map(latlngs), {
        color: isColor(o.props.color ?? '') ? o.props.color : '#888', weight: 2, opacity: 0.45, interactive: false, renderer: canvasRenderer,
      }).addTo(contextLayer);
    }
  }

  function renderSegments() {
    segLayer.clearLayers();
    const f = feature();
    if (!f) return;
    f.lines.forEach((line, i) => {
      const poly = L.polyline(latlngs(line), {
        color: segmentColor(i), weight: i === activeSeg ? 6 : 3, opacity: i === activeSeg ? 1 : 0.7, renderer: svgRenderer, className: 'seg',
      }).addTo(segLayer);
      poly.on('click', (e) => {
        if (drawing) return;
        L.DomEvent.stopPropagation(e);
        setActive(i);
      });
    });
  }

  function vertexIcon(cls, size) { return L.divIcon({ className: cls, iconSize: [size, size] }); }

  function renderHandles() {
    handleLayer.clearLayers();
    const f = feature();
    if (!f || drawing || !f.lines[activeSeg]) return;
    const line = f.lines[activeSeg];
    const bounds = map.getBounds().pad(0.15);
    const px = (i) => map.latLngToContainerPoint([line[i][1], line[i][0]]);
    const visible = [];
    let last = null;
    for (let i = 0; i < line.length; i++) {
      if (!bounds.contains([line[i][1], line[i][0]])) continue;
      const p = px(i);
      if (!last || i === line.length - 1 || last.distanceTo(p) >= MIN_GAP) { visible.push(i); last = p; }
    }
    if (visible.length > MAX_HANDLES) {
      status.textContent = `Segment ${activeSeg + 1}: ${line.length} points, zoom in to edit them`;
      return;
    }
    const polyOfActive = () => segLayer.getLayers()[activeSeg];

    for (const i of visible) {
      const marker = L.marker([line[i][1], line[i][0]], { draggable: true, icon: vertexIcon('vtx', 14), keyboard: false, zIndexOffset: 1000, title: `Point ${i + 1}` });
      marker.on('dragstart', () => { hist()?.checkpoint(); });
      marker.on('drag', () => {
        const ll = latlngs(f.lines[activeSeg]);
        const p = marker.getLatLng();
        ll[i] = [p.lat, p.lng];
        polyOfActive()?.setLatLngs(ll);
      });
      marker.on('dragend', () => {
        const p = marker.getLatLng();
        moveVertex(f, activeSeg, i, [p.lng, p.lat]);
        committed();
      });
      const remove = () => {
        const hs = hist();
        hs?.checkpoint();
        if (!deleteVertex(f, activeSeg, i)) { hs?.undo(); status.textContent = 'A segment keeps at least two points.'; return; }
        committed();
      };
      marker.on('contextmenu', (e) => { L.DomEvent.preventDefault(e); remove(); });
      marker.on('dblclick', (e) => { L.DomEvent.stop(e); remove(); });
      marker.on('click', (e) => { if (e.originalEvent?.altKey) remove(); });
      marker.addTo(handleLayer);
    }
    // handles between two consecutive visible points: click or drag to add a point
    for (const i of visible) {
      if (!visible.includes(i + 1) || px(i).distanceTo(px(i + 1)) < MID_GAP) continue;
      const mid = [(line[i][1] + line[i + 1][1]) / 2, (line[i][0] + line[i + 1][0]) / 2];
      const marker = L.marker(mid, { draggable: true, icon: vertexIcon('vtx-mid', 10), keyboard: false, zIndexOffset: 500, title: 'Add a point' });
      let inserted = false;
      marker.on('dragstart', () => {
        hist()?.checkpoint();
        insertVertex(f, activeSeg, i, [mid[1], mid[0]]);
        inserted = true;
      });
      marker.on('drag', () => {
        const ll = latlngs(f.lines[activeSeg]);
        const p = marker.getLatLng();
        ll[i + 1] = [p.lat, p.lng];
        polyOfActive()?.setLatLngs(ll);
      });
      marker.on('dragend', () => {
        const p = marker.getLatLng();
        moveVertex(f, activeSeg, i + 1, [p.lng, p.lat]);
        committed();
      });
      marker.on('click', () => {
        if (inserted) return;
        hist()?.checkpoint();
        insertVertex(f, activeSeg, i, [mid[1], mid[0]]);
        committed();
      });
      marker.addTo(handleLayer);
    }
  }

  function fit() {
    const f = feature();
    let pts = f ? f.lines.flat() : [];
    if (!pts.length) pts = others.flatMap((o) => o.lines.flat());
    if (!pts.length) { map.setView([46.6, 2.4], 5); return; }
    map.fitBounds(L.latLngBounds(pts.map(([lon, lat]) => [lat, lon])), { padding: [24, 24], maxZoom: 17 });
  }

  function setActive(i, { fit = true, silent = false } = {}) {
    activeSeg = i;
    renderSegments();
    renderHandles();
    updateButtons();
    const f = feature();
    if (fit && f?.lines[i]) map.fitBounds(L.latLngBounds(latlngs(f.lines[i])), { padding: [40, 40], maxZoom: 17 });
    if (!silent) onActive?.(i);
  }

  // ---- Drawing a new segment ----
  function startDrawing() {
    drawing = { points: [] };
    drawLayer.clearLayers();
    handleLayer.clearLayers();
    updateButtons();
  }
  function stopDrawing() {
    drawing = null;
    drawLayer.clearLayers();
    renderHandles();
    updateButtons();
  }
  function finishDrawing() {
    if (!drawing) return;
    const points = drawing.points;
    drawing = null;
    drawLayer.clearLayers();
    const f = feature();
    if (f) {
      hist()?.checkpoint();
      const index = addSegment(f, points);
      if (index < 0) { hist()?.undo(); status.textContent = 'A segment needs two different points.'; renderHandles(); updateButtons(); return; }
      activeSeg = index;
    } else {
      const created = points.length >= 2 ? createWithSegment(points) : null;
      if (!created) { status.textContent = 'A segment needs two different points.'; renderHandles(); updateButtons(); return; }
      activeSeg = 0;
    }
    committed();
  }
  function drawClick(e) {
    if (!drawing) return;
    drawing.points.push([e.latlng.lng, e.latlng.lat]);
    drawLayer.clearLayers();
    L.polyline(drawing.points.map(([lon, lat]) => [lat, lon]), { color: '#d62d20', weight: 3, dashArray: '6 6', interactive: false }).addTo(drawLayer);
    drawing.points.forEach(([lon, lat]) => L.circleMarker([lat, lon], { radius: 4, color: '#d62d20', fillOpacity: 1, interactive: false }).addTo(drawLayer));
    updateButtons();
  }

  // ---- Controls ----
  const undo = () => { if (hist()?.undo()) committed(); };
  const redo = () => { if (hist()?.redo()) committed(); };
  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);
  drawBtn.addEventListener('click', () => (drawing ? finishDrawing() : startDrawing()));
  cancelBtn.addEventListener('click', stopDrawing);
  fitBtn.addEventListener('click', () => { const f = feature(); if (f?.lines[activeSeg]) fit(); });
  othersBox.addEventListener('change', renderContext);

  const onKey = (e) => {
    if (destroyed) return;
    if (!element.isConnected) { destroy(); return; }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
    else if (e.key === 'Escape' && drawing) stopDrawing();
    else if (e.key === 'Enter' && drawing) finishDrawing();
  };

  function start() {
    if (map || destroyed) return;
    map = L.map(canvas, { doubleClickZoom: false, zoomSnap: 0.5 });
    canvasRenderer = L.canvas({ padding: 0.5 });
    svgRenderer = L.svg({ padding: 0.5 });
    const tiles = CONFIG.tiles;
    L.tileLayer(tiles.url, { attribution: tiles.attribution, maxZoom: tiles.maxZoom || 19 }).addTo(map);
    contextLayer = L.layerGroup().addTo(map);
    segLayer = L.featureGroup().addTo(map);
    drawLayer = L.layerGroup().addTo(map);
    handleLayer = L.layerGroup().addTo(map);
    map.on('click', drawClick);
    map.on('dblclick', () => { if (drawing) finishDrawing(); });
    map.on('moveend', renderHandles);
    document.addEventListener('keydown', onKey);
    map.invalidateSize();
    renderContext();
    renderSegments();
    fit();
    renderHandles();
    updateButtons();
  }

  /** Rebuilds the layers after a change made outside the map (replace, simplify, revert…). */
  function refresh() {
    if (!map) return;
    history = null; historyOf = null;
    const f = feature();
    if (!f || activeSeg >= f.lines.length) activeSeg = 0;
    renderSegments();
    renderHandles();
    updateButtons();
  }

  function destroy() {
    destroyed = true;
    document.removeEventListener('keydown', onKey);
    if (map) { map.remove(); map = null; }
  }

  return { element, lineId, start, refresh, setActive, destroy };
}
