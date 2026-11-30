// The alerts page of the app (trafic.json `lines`): groups of lines, each with a header (mode icon, title, logo)
// and its lines (id, name, logo or colour badge, dark logo, disabled).

import { h, clear, append } from './dom.js';
import { icon } from './icons.js';
import { state, loadTrafic, notify } from './state.js';
import { GROUP_MODES, addMissingLines, isHeader, lineIdsOf, modeOf, newGroup, newLine, transportLogoOf } from './groups.js';
import { MODE_FOLDERS, safeFileName } from './validate.js';
import { logoField } from './widgets.js';

let filterText = '';

const norm = (v) => String(v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const titleText = (t) => (typeof t === 'string' ? t : t?.en ?? '');
const groupLabel = (group, i) => titleText(group[0]?.title) || modeOf(group[0]?.transportLogo) || `group ${i + 1}`;
const hex6 = (c) => { const v = String(c || '').replace('#', ''); return `#${v.length === 3 ? [...v].map((x) => x + x).join('') : v.padEnd(6, '0').slice(0, 6)}`; };

function swap(list, i, j) { if (i < 0 || j < 0 || i >= list.length || j >= list.length) return false; [list[i], list[j]] = [list[j], list[i]]; return true; }

export function renderAlertsTab(root, ctx) {
  clear(root);
  if (!state.net) { root.append(h('p', { class: 'hint' }, 'Choose a network first.')); return; }
  const w = state.work;
  root.append(h('h2', {}, `Alerts page of ${state.net.id}`));
  if (w.traficText === undefined) {
    root.append(h('p', { class: 'hint' }, 'Loading…'));
    loadTrafic(ctx.gh).then(() => renderAlertsTab(root, ctx)).catch((e) => { clear(root); root.append(h('p', { class: 'err' }, `Cannot load trafic.json: ${e.message}`)); });
    return;
  }
  if (typeof w.traficText !== 'string' && !w.trafic) {
    root.append(h('div', { class: 'empty' },
      h('p', {}, 'This network is not on the service alerts page of the app yet.'),
      h('button', {
        type: 'button', class: 'primary',
        onclick: () => { state.trafic = { companyName: '', city: '', companyLogo: '', gtfsRTUrl: '' }; w.groups ??= []; notify(); renderAlertsTab(root, ctx); },
      }, icon('plus', 16), 'Add it to the alerts page')),
      h('p', { class: 'hint' }, 'Then give the network a logo in Browse (settings of the network), and list its lines here.'));
    return;
  }
  if (!w.groups) { root.append(h('p', { class: 'hint' }, 'trafic.json lists several networks: edit its lines by hand.')); return; }
  const groups = w.groups;

  const summary = h('p', { class: 'hint' });
  const list = h('div');
  const addMode = h('select', { 'aria-label': 'Mode of the new group' }, GROUP_MODES.map((m) => h('option', { value: m }, m)));
  const filter = h('input', {
    type: 'search', placeholder: 'Filter the lines…', value: filterText, 'aria-label': 'Filter the lines',
    oninput: (e) => { filterText = e.target.value; draw(); },
  });
  const missingBtn = h('button', { type: 'button' });

  const changed = () => { notify(); updateSummary(); };
  const updateSummary = () => {
    const lines = groups.reduce((n, g) => n + g.filter((i) => !isHeader(i)).length, 0);
    summary.textContent = `${groups.length} group(s) · ${lines} line(s)`;
    const missing = state.csv.rows.filter((r) => r.fields[1].trim() && !lineIdsOf(groups).has(r.fields[1].trim())).length;
    missingBtn.textContent = '';
    missingBtn.append(icon('list', 16), `Add the ${missing} missing line(s) of the Lines tab`);
    missingBtn.disabled = missing === 0;
  };
  missingBtn.addEventListener('click', () => { const n = addMissingLines(groups, state.csv.rows); changed(); draw(); summary.textContent += ` · ${n} added`; });

  const draw = () => {
    clear(list);
    const q = norm(filterText);
    groups.forEach((group, gi) => list.append(groupCard(group, gi)));
    if (!groups.length) list.append(h('div', { class: 'empty' }, 'No group yet: add one, or add the lines of the Lines tab.'));
    updateSummary();
    void q;
  };

  function titleEditor(header) {
    const translations = h('div', { class: 'translations' });
    const single = h('input', {
      type: 'text', class: 'wide', placeholder: 'Title (optional)', 'aria-label': 'Group title', value: typeof header.title === 'string' ? header.title : header.title?.en ?? '',
      oninput: (e) => {
        const v = e.target.value;
        if (typeof header.title === 'object' && header.title) header.title.en = v;
        else if (v) header.title = v; else delete header.title;
        changed();
      },
    });
    const drawTranslations = () => {
      clear(translations);
      if (!header.title || typeof header.title !== 'object') return;
      Object.entries(header.title).forEach(([lang, text]) => {
        if (lang === 'en') return;
        translations.append(h('div', { class: 'row nowrap' },
          h('input', { type: 'text', class: 'short', value: lang, maxlength: '2', 'aria-label': 'Language', onchange: (e) => { const t = header.title; const v = t[lang]; delete t[lang]; t[e.target.value.trim().toLowerCase()] = v; changed(); drawTranslations(); } }),
          h('input', { type: 'text', value: text, 'aria-label': 'Translation', oninput: (e) => { header.title[lang] = e.target.value; changed(); } }),
          h('button', { type: 'button', class: 'small danger ghost', 'aria-label': 'Remove the translation', onclick: () => { delete header.title[lang]; changed(); drawTranslations(); } }, icon('x', 14))));
      });
    };
    drawTranslations();
    return h('div', {}, single,
      h('details', {}, h('summary', {}, 'Translations of the title'), translations,
        h('button', {
          type: 'button', class: 'small',
          onclick: () => {
            if (typeof header.title !== 'object' || !header.title) header.title = { en: typeof header.title === 'string' ? header.title : single.value };
            let n = 'fr';
            for (const c of ['fr', 'de', 'es', 'it', 'nl', 'ja']) if (!(c in header.title)) { n = c; break; }
            header.title[n] = '';
            changed();
            drawTranslations();
          },
        }, icon('plus', 14), 'Add a language')));
  }

  function groupCard(group, gi) {
    const header = group[0];
    const mode = modeOf(header.transportLogo);
    const modeSel = h('select', { 'aria-label': 'Mode of the group' }, GROUP_MODES.map((m) => h('option', { value: m }, m)), mode ? null : h('option', { value: '' }, header.transportLogo));
    modeSel.value = mode || '';
    modeSel.addEventListener('change', () => { if (modeSel.value) { header.transportLogo = transportLogoOf(modeSel.value); changed(); } });
    const q = norm(filterText);
    const rows = h('tbody');
    group.forEach((item, li) => {
      if (li === 0) return;
      if (q && !norm(`${item.lineName ?? ''} ${item.lineId ?? ''}`).includes(q)) return;
      rows.append(lineRow(group, item, li));
    });
    const dir = state.net;
    void dir;
    return h('section', { class: 'card group-card' },
      h('div', { class: 'group-head' },
        h('div', { class: 'group-fields' },
          h('label', {}, 'Mode', modeSel),
          h('label', {}, 'Title', titleEditor(header)),
          h('label', {}, 'Logo of the group (optional)', logoField({
            placeholder: 'operators/name.png',
            value: header.logo || '',
            onChange: (v) => { if (v) header.logo = v; else delete header.logo; changed(); },
            suggest: (ext) => `operators/${safeFileName(titleText(header.title) || `group-${gi + 1}`)}.${ext}`,
          }))),
        h('div', { class: 'row-inline' },
          h('button', { type: 'button', class: 'small', title: 'Move up', 'aria-label': 'Move the group up', disabled: gi === 0, onclick: () => { swap(groups, gi, gi - 1); changed(); draw(); } }, '↑'),
          h('button', { type: 'button', class: 'small', title: 'Move down', 'aria-label': 'Move the group down', disabled: gi === groups.length - 1, onclick: () => { swap(groups, gi, gi + 1); changed(); draw(); } }, '↓'),
          h('button', { type: 'button', class: 'small danger', title: 'Delete the group', 'aria-label': 'Delete the group', onclick: () => { groups.splice(gi, 1); changed(); draw(); } }, icon('trash', 15)))),
      h('div', { class: 'table-wrap' }, h('table', { class: 'line-table' },
        h('thead', {}, h('tr', {}, ['lineId', 'Name', 'Logo', 'Dark logo', 'Off', ''].map((t) => h('th', {}, t)))), rows)),
      h('div', { class: 'row' },
        h('button', { type: 'button', onclick: () => { group.push(newLine()); changed(); draw(); } }, icon('plus', 16), 'Add a line'),
        h('span', { class: 'hint' }, `${group.length - 1} line(s)`)));
  }

  function lineRow(group, item, li) {
    const mode = modeOf(group[0].transportLogo) || 'bus';
    const folder = MODE_FOLDERS[Object.keys(MODE_FOLDERS).find((k) => MODE_FOLDERS[k] === mode)] || mode;
    const nameOf = () => safeFileName(item.lineName || item.lineId || 'line') || 'line';
    const cell = h('td', {});
    const drawLogo = () => {
      clear(cell);
      if (item.lineLogo && typeof item.lineLogo === 'object') {
        const b = item.lineLogo;
        cell.append(h('div', { class: 'badge-edit' },
          h('input', { type: 'text', class: 'short', value: b.textDisplay ?? '', 'aria-label': 'Badge text', oninput: (e) => { b.textDisplay = e.target.value; changed(); } }),
          h('input', { type: 'color', value: hex6(b.color), 'aria-label': 'Badge colour', oninput: (e) => { b.color = e.target.value.slice(1); changed(); } }),
          h('input', { type: 'color', value: hex6(b.textColor), 'aria-label': 'Badge text colour', oninput: (e) => { b.textColor = e.target.value.slice(1); changed(); } }),
          h('button', { type: 'button', class: 'small', onclick: () => { item.lineLogo = ''; changed(); drawLogo(); } }, 'Use an image')));
      } else {
        cell.append(logoField({
          value: item.lineLogo || '',
          placeholder: 'metro/A.png',
          onChange: (v) => { item.lineLogo = v; changed(); },
          suggest: (ext) => `${folder}/${nameOf()}.${ext}`,
        }), h('button', {
          type: 'button', class: 'small ghost',
          onclick: () => { item.lineLogo = { textDisplay: (item.lineName || '?').slice(0, 4), color: '3358d4', textColor: 'ffffff' }; changed(); drawLogo(); },
        }, 'Use a colour badge'));
      }
    };
    drawLogo();
    const others = groups.map((g, i) => [g, i]).filter(([g]) => g !== group);
    const move = h('select', { 'aria-label': 'Move to another group', class: 'small-select' }, h('option', { value: '' }, 'Move…'),
      others.map(([g, i]) => h('option', { value: String(i) }, `→ ${groupLabel(g, i)}`)));
    move.addEventListener('change', () => {
      if (!move.value) return;
      group.splice(group.indexOf(item), 1);
      groups[Number(move.value)].push(item);
      changed(); draw();
    });
    return h('tr', {},
      h('td', {}, h('input', { type: 'text', class: 'mono', value: item.lineId ?? '', 'aria-label': 'lineId', oninput: (e) => { item.lineId = e.target.value.trim(); changed(); } })),
      h('td', {}, h('input', { type: 'text', value: item.lineName ?? '', 'aria-label': 'Line name', oninput: (e) => { item.lineName = e.target.value; changed(); } })),
      cell,
      h('td', {}, logoField({
        placeholder: 'dark version (optional)',
        value: item.lineLogoDark || '',
        onChange: (v) => { if (v) item.lineLogoDark = v; else delete item.lineLogoDark; changed(); },
        suggest: (ext) => `${folder}/${nameOf()}_dark.${ext}`,
      })),
      h('td', {}, h('input', { type: 'checkbox', checked: item.isDisabled === true, 'aria-label': 'Disabled', onchange: (e) => { if (e.target.checked) item.isDisabled = true; else delete item.isDisabled; changed(); } })),
      h('td', { class: 'nowrap' }, h('div', { class: 'row-inline' },
        h('button', { type: 'button', class: 'small', 'aria-label': 'Move the line up', disabled: li <= 1, onclick: () => { swap(group, li, li - 1); changed(); draw(); } }, '↑'),
        h('button', { type: 'button', class: 'small', 'aria-label': 'Move the line down', disabled: li >= group.length - 1, onclick: () => { swap(group, li, li + 1); changed(); draw(); } }, '↓'),
        move,
        h('button', { type: 'button', class: 'small danger', 'aria-label': 'Delete the line', onclick: () => { group.splice(group.indexOf(item), 1); changed(); draw(); } }, icon('trash', 15)))));
  }

  append(root,
    h('p', { class: 'hint' }, 'The service alerts screen of the app lists these lines, by group (the first item of a group is its header: mode icon, title, logo). ',
      'A line can have a logo image, or a colour badge, and a dark-theme logo; a line marked Off is shown as disabled.'),
    h('div', { class: 'row' },
      h('div', { class: 'search' }, icon('search'), filter),
      h('label', { class: 'inline' }, 'New group ', addMode),
      h('button', { type: 'button', onclick: () => { groups.push(newGroup(addMode.value)); changed(); draw(); } }, icon('plus', 16), 'Add a group'),
      missingBtn),
    summary, list);
  draw();
}
