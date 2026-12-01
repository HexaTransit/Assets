import { h, clear } from './dom.js';
import { state, notify } from './state.js';
import { newRow, touch } from './csv.js';
import { searchStops, stopRoutes } from './transitous.js';
import { MODE_FOLDERS, MODES } from './validate.js';
import { takeRouteLine } from './route.js';
import { logoField, defaultLogoName } from './widgets.js';

const COL = { lineId: 1, name: 2, logo: 3, type: 4, priority: 5, dark: 6 };

export function renderLinesTab(root) {
  clear(root);
  if (!state.net) { root.append(h('p', { class: 'hint' }, 'Choose a network first.')); return; }
  const tbody = h('tbody');
  const count = h('span', { class: 'hint' });

  const edit = (row, col, value) => { row.fields[col] = value; touch(row); notify(); };

  const drawRows = () => {
    clear(tbody);
    state.csv.rows.forEach((row, i) => {
      const f = row.fields;
      const legacy = row.raw !== null;
      tbody.append(h('tr', { class: legacy ? '' : 'edited' },
        h('td', {}, h('input', { type: 'text', class: 'mono', value: f[COL.lineId], 'aria-label': 'line_id', oninput: (e) => edit(row, COL.lineId, e.target.value.trim()) })),
        h('td', {}, h('input', { type: 'text', value: f[COL.name], 'aria-label': 'Line name', oninput: (e) => edit(row, COL.name, e.target.value) })),
        h('td', {}, logoField({
          value: f[COL.logo],
          onChange: (v) => edit(row, COL.logo, v),
          suggest: (ext) => defaultLogoName(MODE_FOLDERS[f[COL.type]] || 'other', f[COL.name], ext),
        })),
        h('td', {}, typeSelect(f[COL.type], (v) => edit(row, COL.type, v))),
        h('td', {}, h('input', { type: 'checkbox', checked: f[COL.priority] === '1', 'aria-label': 'Priority', onchange: (e) => edit(row, COL.priority, e.target.checked ? '1' : '0') })),
        h('td', {}, h('input', { type: 'checkbox', checked: f[COL.dark] === '1', 'aria-label': 'Dark mode', onchange: (e) => edit(row, COL.dark, e.target.checked ? '1' : '0') })),
        h('td', {}, h('button', { type: 'button', class: 'small danger', onclick: () => { state.csv.rows.splice(i, 1); drawRows(); notify(); } }, 'Delete')),
      ));
    });
    count.textContent = `${state.csv.rows.length} line(s)`;
  };

  const add = (values = {}) => {
    const row = newRow(state.net.id);
    Object.assign(row.fields, [state.net.id, values.lineId || '', values.name || '', '', values.type || 'BUS', '0', '0']);
    state.csv.rows.push(row);
    drawRows();
    notify();
  };

  root.append(
    h('h2', {}, `Lines of ${state.net.id}`),
    h('p', { class: 'hint' }, 'One row per line. The line_id is the route_id of the Transitous GTFS feed; ',
      'a logo is a png, jpg or webp image (any size, it is shrunk at deployment). Rows you do not edit are left untouched.'),
    finder(add),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, [['line_id', 'route_id of the Transitous GTFS feed (column line_id)'], ['Name', 'Line name shown by the app (column lineName)'],
        ['Logo', 'Logo of the line, relative to the network folder (column logoPath)'], ['Type', 'Mode of the line (column type)'],
        ['Priority', 'Column isPriority (1 = checked)'], ['Dark', 'Column darkMode (1 = checked)'], ['', '']].map(([t, tip]) => h('th', { title: tip }, t)))),
      tbody)),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => add() }, 'Add a line'), count),
  );
  drawRows();
  const target = takeRouteLine();
  if (target) {
    const input = [...root.querySelectorAll('input[aria-label="line_id"]')].find((i) => i.value === target);
    const tr = input?.closest('tr');
    if (tr) { tr.scrollIntoView?.({ block: 'center' }); tr.classList.add('flash'); }
  }
}

function typeSelect(value, onChange) {
  const sel = h('select', { 'aria-label': 'Type' }, MODES.map((m) => h('option', { value: m }, m)));
  if (value && !MODES.includes(value)) sel.append(h('option', { value }, value)); // legacy value kept as is
  sel.value = value;
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

/** Finds route ids from a stop: type a stop name, pick it, add its routes. */
function finder(addLine) {
  const results = h('div', { class: 'finder-results' });
  const input = h('input', { type: 'search', placeholder: 'Search a stop served by the network (e.g. "République Rennes")', class: 'wide', 'aria-label': 'Stop name' });
  const say = (t) => { clear(results); results.append(h('p', { class: 'hint' }, t)); };

  const showRoutes = async (stop) => {
    say('Loading routes…');
    try {
      const routes = await stopRoutes(stop.id, state.feeds);
      const mine = routes.filter((r) => r.feed);
      const seen = new Set(state.csv.rows.map((r) => r.fields[COL.lineId]));
      clear(results);
      if (!mine.length) {
        results.append(h('p', { class: 'hint' }, state.feeds.length
          ? 'No route of this stop belongs to the feeds declared for the network.'
          : 'Declare the network feeds first (Network tab).'));
        return;
      }
      const uniq = new Map(mine.map((r) => [r.lineId, r]));
      results.append(h('ul', { class: 'plain routes' }, [...uniq.values()].map((r) => h('li', {},
        h('span', { class: 'swatch', style: `background:#${/^[0-9a-f]{6}$/i.test(r.color) ? r.color : 'ccc'};color:#${/^[0-9a-f]{6}$/i.test(r.textColor) ? r.textColor : '000'}` }, r.shortName || '?'),
        ` ${r.longName} `, h('span', { class: 'hint' }, `${r.mode} · `), h('code', {}, r.lineId), ' ',
        seen.has(r.lineId)
          ? h('span', { class: 'hint' }, 'already listed')
          : h('button', { type: 'button', class: 'small', onclick: (e) => { addLine({ lineId: r.lineId, name: r.shortName, type: r.mode }); e.target.disabled = true; } }, 'Add')))));
    } catch (e) { say(`Transitous: ${e.message}`); }
  };

  const search = async () => {
    const text = input.value.trim();
    if (text.length < 2) return;
    say('Searching…');
    try {
      const stops = await searchStops(text);
      clear(results);
      if (!stops.length) { say('No stop found.'); return; }
      results.append(h('ul', { class: 'plain' }, stops.map((s) => h('li', {},
        h('button', { type: 'button', class: 'link', onclick: () => showRoutes(s) }, s.name),
        h('span', { class: 'hint' }, ` ${s.area} · ${s.modes.join(', ')}`)))));
    } catch (e) { say(`Transitous: ${e.message}`); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
  return h('details', { class: 'card' },
    h('summary', {}, 'Find lines from a stop (Transitous)'),
    h('div', { class: 'row' }, input, h('button', { type: 'button', onclick: search }, 'Search')), results);
}
