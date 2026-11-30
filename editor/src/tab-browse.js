import { CONFIG } from '../config.js';
import { h, svg, append, clear } from './dom.js';
import { icon } from './icons.js';
import {
  state, notify, openNetwork, createNetwork, deleteNetwork, restoreNetwork, renameNetwork, cancelRename, deleteCountry, restoreCountry,
  addCountry, editCountry, listCountries, listNetworks, networkFileCount, countryFileCount, computeChanges, loadTrafic,
} from './state.js';
import { listFeeds } from './transitous.js';
import { FOLDER_RE, safeFileName, validateImage } from './validate.js';
import { logoField } from './widgets.js';
import { readImage } from './image.js';
import { NE_SOURCE, CODE_RE, findCountryFeature, generateShape, validateCountry, validateNames, validateShapeSvg } from './country.js';

let selected = null;   // country code whose networks are shown
let query = '';
let adding = false;    // the country form is open: true to add a country, a country code to edit it
let naturalEarth = null;

const raw = (path) => `https://raw.githubusercontent.com/${CONFIG.repo}/${CONFIG.baseBranch}/${path}`;
const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function renderBrowseTab(root, ctx) {
  clear(root);
  const countries = listCountries();
  if (!selected || !countries.some((c) => c.code === selected)) selected = state.net?.country || countries.find((c) => !c.deleted)?.code || null;

  const search = h('input', {
    type: 'search', placeholder: 'Search a country or a network…', value: query, 'aria-label': 'Search',
    oninput: (e) => { query = e.target.value; renderBrowseTab(root, ctx); root.querySelector('input[type=search]').focus(); },
  });
  append(root,
    h('h2', {}, 'Browse'),
    h('p', { class: 'hint' }, 'Pick a network to edit, create a new one, or add or remove a whole country. Everything you do is collected in one pull request, which you review at the end.'),
    h('div', { class: 'search' }, icon('search'), search),
    countryTiles(countries, root, ctx),
    adding ? countryForm(root, ctx, typeof adding === 'string' ? adding : null) : null,
    selected ? networkTiles(selected, countries, root, ctx) : null,
    state.work ? networkSettings(root, ctx) : null,
  );
}

// ---- Countries --------------------------------------------------------------

function flagImage(c) {
  if (c.isNew) {
    const flag = state.newCountries.get(c.code)?.flag;
    return flag ? h('img', { class: 'flag', alt: '', src: URL.createObjectURL(new Blob([flag])) }) : h('span', { class: 'flag' });
  }
  return h('img', { class: 'flag', alt: '', src: raw(`logo/${c.code}/flag.png`), loading: 'lazy' });
}

function countryTiles(countries, root, ctx) {
  const q = norm(query);
  const shown = countries.filter((c) => !q || norm(c.name).includes(q) || c.code.includes(q)
    || listNetworks(c.code).some((n) => norm(n.folder).includes(q)));
  const tiles = shown.map((c) => {
    const nets = listNetworks(c.code).length;
    return h('div', {
      class: `tile${c.code === selected ? ' active' : ''}${c.deleted ? ' deleted' : ''}`, role: 'button', tabindex: c.deleted ? -1 : 0,
      onclick: () => { if (!c.deleted) { selected = c.code; adding = false; renderBrowseTab(root, ctx); } },
      onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && !c.deleted) { e.preventDefault(); selected = c.code; adding = false; renderBrowseTab(root, ctx); } },
    },
    h('div', { class: 'name' }, flagImage(c), c.name),
    h('div', { class: 'meta' }, `${c.code.toUpperCase()} · ${nets} network${nets === 1 ? '' : 's'}`,
      c.isNew ? h('span', { class: 'pill new' }, 'new') : null,
      c.edited ? h('span', { class: 'pill edited' }, 'edited') : null,
      c.deleted ? h('span', { class: 'pill gone' }, ' deleted') : null),
    h('div', { class: 'actions' }, c.deleted
      ? h('button', { type: 'button', class: 'small', title: 'Undo', onclick: (e) => { e.stopPropagation(); restoreCountry(c.code); notify(); renderBrowseTab(root, ctx); } }, icon('undo', 14), 'Undo')
      : [c.isNew ? null : h('button', {
        type: 'button', class: 'small ghost', title: `Edit ${c.name}`, 'aria-label': `Edit ${c.name}`,
        onclick: (e) => { e.stopPropagation(); adding = c.code; renderBrowseTab(root, ctx); },
      }, icon('pencil', 15)),
      h('button', {
        type: 'button', class: 'small danger ghost', title: `Delete ${c.name}`, 'aria-label': `Delete ${c.name}`,
        onclick: (e) => { e.stopPropagation(); deleteCountry(c.code); notify(); renderBrowseTab(root, ctx); },
      }, icon('trash', 15))]));
  });
  tiles.push(h('button', {
    type: 'button', class: 'tile add', onclick: () => { adding = true; renderBrowseTab(root, ctx); },
  }, icon('plus'), 'Add a country'));
  return h('div', { class: 'tiles', role: 'list' }, tiles);
}

// ---- Networks ---------------------------------------------------------------

function networkTiles(cc, countries, root, ctx) {
  const country = countries.find((c) => c.code === cc);
  if (!country || country.deleted) return h('div', { class: 'empty' }, 'This country will be deleted with its networks.');
  const q = norm(query);
  const changes = computeChanges();
  const nets = listNetworks(cc).filter((n) => !q || norm(n.folder).includes(q) || norm(country.name).includes(q));
  const newName = h('input', { type: 'text', placeholder: 'new-network', 'aria-label': 'New network folder', class: 'wide' });
  const form = h('div', { class: 'card', hidden: true },
    h('h3', {}, `New network in ${country.name}`),
    h('p', { class: 'hint' }, 'The folder name gives the network id: lowercase letters, digits and dashes (e.g. "star" → ', h('code', {}, `${cc}-star`), ').'),
    h('div', { class: 'row' }, newName,
      h('button', {
        type: 'button', class: 'primary',
        onclick: () => {
          const name = newName.value.trim();
          if (!FOLDER_RE.test(name)) { newName.setCustomValidity('x'); alert('Use lowercase letters, digits and dashes, e.g. "star".'); return; }
          if (listNetworks(cc).some((n) => n.folder === name)) { alert('This network already exists.'); return; }
          createNetwork(cc, name);
          notify();
          ctx.onOpened();
        },
      }, icon('plus', 16), 'Create network')));

  const renameInput = h('input', { type: 'text', class: 'wide', 'aria-label': 'New folder name' });
  const renameNote = h('p', { class: 'err', role: 'status' });
  let renaming = null;
  const renameForm = h('div', { class: 'card', hidden: true },
    h('h3', {}, 'Rename a network'),
    h('p', { class: 'hint' }, 'The files move to the new folder and the id changes everywhere (',
      h('code', {}, 'agency_id'), ' of lines_picto.csv, ', h('code', {}, 'companyId'), ' of trafic.json). The app uses this id for favourites and alerts: rename a network to fix a mistake, not to restyle it.'),
    h('div', { class: 'row' }, renameInput,
      h('button', {
        type: 'button', class: 'primary',
        onclick: async () => {
          renameNote.textContent = '';
          ctx.setBusy(true);
          let error;
          try { error = await renameNetwork(ctx.gh, renaming, renameInput.value.trim()); } catch (e) { error = e.message; }
          ctx.setBusy(false);
          if (error) { renameNote.textContent = error; return; }
          notify();
          ctx.onOpened();
        },
      }, icon('pencil', 16), 'Rename'),
      h('button', { type: 'button', onclick: () => { renameForm.hidden = true; } }, 'Cancel')),
    renameNote);

  const tiles = nets.map((n) => {
    const edited = !n.deleted && changes.some((c) => c.path.startsWith(`logo/${n.country}/${n.folder}/`));
    const open = async () => {
      if (n.deleted || n.renamedTo) return;
      ctx.setBusy(true);
      try {
        if (n.isNew) createNetwork(n.country, n.folder); else await openNetwork(ctx.gh, n.country, n.folder);
      } catch (e) { alert(`Cannot open ${n.id}: ${e.message}`); ctx.setBusy(false); return; }
      ctx.setBusy(false);
      notify();
      ctx.onOpened();
    };
    return h('div', {
      class: `tile${state.net?.id === n.id ? ' active' : ''}${n.deleted || n.renamedTo ? ' deleted' : ''}`, role: 'button', tabindex: n.deleted || n.renamedTo ? -1 : 0,
      onclick: open, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
    },
    h('div', { class: 'name' }, icon('folder', 16), n.folder),
    h('div', { class: 'meta' }, n.id,
      n.isNew ? h('span', { class: 'pill new' }, 'new') : null,
      n.renamedFrom ? h('span', { class: 'pill new' }, `renamed from ${n.renamedFrom}`) : null,
      n.renamedTo ? h('span', { class: 'pill gone' }, `renamed → ${n.renamedTo}`) : null,
      edited && !n.isNew && !n.renamedFrom && !n.renamedTo ? h('span', { class: 'pill edited' }, 'edited') : null,
      n.deleted ? h('span', { class: 'pill gone' }, 'deleted') : null),
    h('div', { class: 'actions' }, n.renamedTo
      ? h('button', { type: 'button', class: 'small', onclick: (e) => { e.stopPropagation(); cancelRename(n.renamedTo); notify(); renderBrowseTab(root, ctx); } }, icon('undo', 14), 'Undo')
      : n.deleted
      ? (state.deletedCountries.has(cc) ? null
        : h('button', { type: 'button', class: 'small', onclick: (e) => { e.stopPropagation(); restoreNetwork(n.id); notify(); renderBrowseTab(root, ctx); } }, icon('undo', 14), 'Undo'))
      : [n.isNew || n.renamedFrom ? null : h('button', {
        type: 'button', class: 'small ghost', 'aria-label': `Rename ${n.id}`, title: 'Rename the folder',
        onclick: (e) => { e.stopPropagation(); renaming = n.id; renameInput.value = n.folder; renameNote.textContent = ''; renameForm.hidden = false; renameInput.focus(); },
      }, icon('pencil', 15)),
      h('button', {
        type: 'button', class: 'small danger ghost', 'aria-label': `Delete ${n.id}`, title: n.isNew ? 'Discard' : `Delete (${networkFileCount(n.id)} files)`,
        onclick: (e) => { e.stopPropagation(); deleteNetwork(n.id); notify(); renderBrowseTab(root, ctx); },
      }, icon('trash', 15))]));
  });
  tiles.push(h('button', { type: 'button', class: 'tile add', onclick: () => { form.hidden = !form.hidden; if (!form.hidden) newName.focus(); } }, icon('plus'), 'New network'));

  return h('section', {},
    h('h3', {}, `Networks in ${country.name}`),
    h('div', { class: 'tiles' }, tiles), form, renameForm);
}

// ---- Network settings -------------------------------------------------------

function networkSettings(root, ctx) {
  const net = state.net;
  const box = h('section', { class: 'card' });
  box.append(h('h3', {}, `Settings of ${net.id}`));

  const feedList = h('ul', { class: 'plain' });
  const drawFeeds = () => {
    clear(feedList);
    state.feeds.forEach((f, i) => feedList.append(h('li', {},
      h('code', {}, f), ' ',
      h('button', { type: 'button', class: 'small', onclick: () => { state.feeds.splice(i, 1); drawFeeds(); notify(); } }, 'Remove'))));
    if (!state.feeds.length) feedList.append(h('li', { class: 'hint' }, 'No feed yet: the app needs at least one.'));
  };
  const datalist = h('datalist', { id: 'feed-options' });
  const feedInput = h('input', { type: 'text', list: 'feed-options', placeholder: 'fr-reseau-urbain-STAR', class: 'wide', 'aria-label': 'Transitous feed' });
  listFeeds(net.country).then((feeds) => feeds.forEach((f) => datalist.append(h('option', { value: f }))));
  const addFeed = () => {
    const v = feedInput.value.trim();
    if (!v) return;
    if (!v.startsWith(`${net.country}-`)) { alert(`A feed id starts with the country code: "${net.country}-…".`); return; }
    if (!state.feeds.includes(v)) state.feeds.push(v);
    feedInput.value = '';
    drawFeeds();
    notify();
  };
  drawFeeds();
  append(box,
    h('h4', {}, 'Transitous feeds'),
    h('p', { class: 'hint' }, 'Feed id = country code + the source name in the ',
      h('a', { href: `https://github.com/public-transport/transitous/blob/main/feeds/${net.country}.json`, target: '_blank', rel: 'noopener' }, 'Transitous feed list'), '.'),
    feedList, datalist,
    h('div', { class: 'row' }, feedInput, h('button', { type: 'button', onclick: addFeed }, icon('plus', 16), 'Add feed')),
    identitySection(root, ctx),
  );
  return box;
}

/** The fields of the network header (name, city, alerts URL, logo), bound to state.trafic. */
function traficFields() {
  const bind = (key) => (e) => { state.trafic[key] = e.target.value.trim(); notify(); };
  return h('div', { class: 'grid2' },
    h('label', {}, 'Network name', h('input', { type: 'text', value: state.trafic.companyName, oninput: bind('companyName') })),
    h('label', {}, 'Main city', h('input', { type: 'text', value: state.trafic.city, oninput: bind('city') })),
    h('label', {}, 'GTFS-RT alerts URL (optional)', h('input', { type: 'url', value: state.trafic.gtfsRTUrl, oninput: bind('gtfsRTUrl') })),
    h('label', {}, 'Network logo', logoField({
      value: state.trafic.companyLogo,
      onChange: (v) => { state.trafic.companyLogo = v; notify(); },
      suggest: (ext) => `${safeFileName(state.net.folder)}.${ext}`,
    })));
}

/**
 * Identity of the network on the service alerts page (trafic.json): editable when the file exists,
 * optional (creates it, without lines) otherwise.
 */
function identitySection(root, ctx) {
  const w = state.work;
  if (w.traficText === undefined) {
    loadTrafic(ctx.gh).then(() => { if (root.querySelector('#identity-loading')) renderBrowseTab(root, ctx); })
      .catch((e) => { const el = root.querySelector('#identity-loading'); if (el) el.textContent = `Cannot read trafic.json: ${e.message}`; });
    return h('div', { id: 'identity-loading', class: 'hint' }, 'Loading the network identity…');
  }
  if (typeof w.traficText === 'string') {
    if (!w.trafic) return h('p', { class: 'hint' }, 'trafic.json lists several networks: edit its header by hand.');
    return h('div', {},
      h('h4', {}, 'Identity and logo'),
      h('p', { class: 'hint' }, 'Shown by the app on the service alerts screen. Changing the logo uploads a new image (it replaces the file of the same name).'),
      traficFields());
  }
  const enabled = h('input', { type: 'checkbox', checked: Boolean(state.trafic) });
  const fields = h('div', { hidden: !state.trafic });
  const draw = () => { clear(fields); if (state.trafic) fields.append(traficFields()); };
  enabled.addEventListener('change', () => {
    state.trafic = enabled.checked ? { companyName: '', city: '', companyLogo: '', gtfsRTUrl: '' } : null;
    fields.hidden = !state.trafic;
    draw();
    notify();
  });
  draw();
  return h('div', {},
    h('h4', {}, 'Service alerts page (optional)'),
    h('label', {}, enabled, ' Also list this network in the service alerts screen (creates trafic.json without lines)'),
    fields);
}

// ---- New country form ---------------------------------------------------------

/** The path of an SVG outline, drawn without ever inserting its markup in the page. */
function outlinePreview(text) {
  const box = /viewBox="([-\d.\s,]+)"/.exec(text)?.[1];
  const d = /<path[^>]*\sd="([^"]*)"/.exec(text)?.[1];
  if (!box || !d || !/^[MmLlHhVvCcSsQqTtAaZz\d.\s,eE+-]*$/.test(d)) return null;
  return svg('svg', { viewBox: box, class: 'outline-preview', role: 'img', 'aria-label': 'Outline preview' }, svg('path', { d, fill: 'currentColor' }));
}

function countryForm(root, ctx, editCode = null) {
  const info = editCode ? state.countries[editCode].info : null;
  const draft = {
    code: editCode || '', names: { en: info?.name?.en || '' }, flag: null, shape: null,
    extra: info ? Object.entries(info.name || {}).filter(([k]) => k !== 'en').map(([k, v]) => [k, v]) : [],
  };
  const status = h('p', { class: 'hint', role: 'status' });
  const code = h('input', { type: 'text', maxlength: '2', placeholder: 'de', class: 'short mono', 'aria-label': 'Country code', value: draft.code, disabled: Boolean(editCode) });
  const en = h('input', { type: 'text', placeholder: 'Germany', 'aria-label': 'English name', value: draft.names.en });
  const extra = h('div', { class: 'grid2' });
  const preview = h('div', { class: 'row' });
  const flagBox = h('div', { class: 'row' });
  const submit = h('button', { type: 'button', class: 'primary', disabled: true }, icon('check', 16), editCode ? 'Save the changes' : 'Add this country');

  const names = () => {
    const out = { en: en.value.trim() };
    for (const [lang, n] of draft.extra) if (lang.trim() || n.trim()) out[lang.trim().toLowerCase()] = n.trim();
    return out;
  };
  const errors = () => (editCode
    ? [...validateNames(names()), ...(draft.shape ? [validateShapeSvg(draft.shape)].filter(Boolean).map((m) => `outline: ${m}`) : [])]
    : validateCountry({ code: code.value.trim().toLowerCase(), names: names(), flagValid: Boolean(draft.flag), shape: draft.shape },
    new Set(listCountries().map((c) => c.code))));
  const refresh = () => {
    const e = errors();
    submit.disabled = e.length > 0;
    status.textContent = e.length ? e[0] : editCode ? 'Ready to save.' : 'Ready to add.';
    clear(preview);
    if (draft.shape) { const p = outlinePreview(draft.shape); if (p) preview.append(p); }
    else if (editCode) preview.append(h('img', { class: 'outline-preview', alt: 'Current outline', src: raw(`logo/${editCode}/shape.svg`) }), h('span', { class: 'hint' }, 'current outline'));
  };
  [code, en].forEach((el) => el.addEventListener('input', refresh));

  const drawExtra = () => {
    clear(extra);
    draft.extra.forEach((pair, i) => extra.append(h('div', { class: 'row' },
      h('input', { type: 'text', maxlength: '2', placeholder: 'fr', value: pair[0], class: 'short', 'aria-label': 'Language code', oninput: (e) => { pair[0] = e.target.value; refresh(); } }),
      h('input', { type: 'text', placeholder: 'Allemagne', value: pair[1], 'aria-label': 'Name', oninput: (e) => { pair[1] = e.target.value; refresh(); } }),
      h('button', { type: 'button', class: 'small danger ghost', 'aria-label': 'Remove', onclick: () => { draft.extra.splice(i, 1); drawExtra(); refresh(); } }, icon('x', 14)))));
  };

  const flagFile = h('input', { type: 'file', accept: 'image/png,image/svg+xml,.svg', hidden: true });
  flagFile.addEventListener('change', async () => {
    const f = flagFile.files[0];
    flagFile.value = '';
    if (!f) return;
    let image;
    try { image = await readImage(f); } catch (e) { status.textContent = e.message; return; }
    const { bytes } = image;
    const check = validateImage(bytes);
    if (check.error || check.ext !== 'png') { status.textContent = check.error || 'the flag must be a PNG or SVG image'; return; }
    draft.flag = bytes;
    clear(flagBox);
    flagBox.append(h('img', { class: 'flag', alt: 'Flag', src: URL.createObjectURL(new Blob([bytes])) }), h('span', { class: 'hint' }, 'flag ready'),
      h('button', { type: 'button', onclick: () => flagFile.click() }, icon('upload', 16), 'Replace'));
    refresh();
  });
  if (editCode) {
    flagBox.append(h('img', { class: 'flag', alt: 'Current flag', src: raw(`logo/${editCode}/flag.png`) }), h('span', { class: 'hint' }, 'current flag'),
      h('button', { type: 'button', onclick: () => flagFile.click() }, icon('upload', 16), 'Replace the flag…'), flagFile);
  } else {
    flagBox.append(h('button', { type: 'button', onclick: () => flagFile.click() }, icon('upload', 16), 'Upload the flag (PNG or SVG)…'), flagFile);
  }

  // Outline
  const a3 = h('input', { type: 'text', maxlength: '3', placeholder: 'DEU', class: 'short mono', 'aria-label': 'ISO alpha-3 code' });
  const bbox = h('input', { type: 'text', placeholder: '-6 41 10 52', class: 'mono', 'aria-label': 'Bounding box' });
  const gen = h('button', { type: 'button' }, icon('globe', 16), 'Generate from Natural Earth');
  gen.addEventListener('click', async () => {
    const cc = code.value.trim().toLowerCase();
    if (!CODE_RE.test(cc)) { status.textContent = 'Enter the two-letter country code first.'; return; }
    gen.disabled = true;
    status.textContent = 'Downloading Natural Earth (3 MB, once)…';
    try {
      naturalEarth ??= await (await fetch(NE_SOURCE)).json();
      const feature = findCountryFeature(naturalEarth, cc, a3.value);
      if (!feature) throw new Error('country not found: enter its ISO alpha-3 code under "Territories"');
      const box = bbox.value.trim() ? bbox.value.trim().split(/[\s,]+/).map(Number) : null;
      if (box && (box.length !== 4 || box.some(Number.isNaN))) throw new Error('bounding box: four numbers (lon min, lat min, lon max, lat max)');
      const out = generateShape(feature, box);
      draft.shape = out.svg;
      status.textContent = `Outline generated: ${out.contours} contour(s), ${out.points} points.`;
    } catch (e) { status.textContent = `Cannot generate the outline: ${e.message}`; }
    gen.disabled = false;
    refresh();
  });
  const svgFile = h('input', { type: 'file', accept: '.svg,image/svg+xml', hidden: true });
  svgFile.addEventListener('change', async () => {
    const f = svgFile.files[0];
    svgFile.value = '';
    if (!f) return;
    const text = await f.text();
    const e = validateShapeSvg(text);
    if (e) { status.textContent = e; return; }
    draft.shape = text;
    refresh();
  });

  submit.addEventListener('click', () => {
    const cc = code.value.trim().toLowerCase();
    if (editCode) {
      editCountry(editCode, { names: names(), flag: draft.flag, shape: draft.shape });
      adding = false;
      notify();
      renderBrowseTab(root, ctx);
      return;
    }
    const c = addCountry(cc, names());
    c.flag = draft.flag;
    c.shape = draft.shape;
    adding = false;
    selected = cc;
    notify();
    renderBrowseTab(root, ctx);
  });

  drawExtra();
  refresh();
  return h('section', { class: 'card' },
    h('h3', {}, editCode ? `Edit ${state.countries[editCode].name}` : 'Add a country'),
    h('p', { class: 'hint' }, editCode ? 'Change the names, replace the flag or the outline; leave them as they are to keep the current ones.' : 'A country has a code, a name, a flag and an outline (shown by the app on the country picker, filled with the flag).'),
    h('div', { class: 'grid2' },
      h('label', {}, 'Code (ISO 3166-1, two letters)', code),
      h('label', {}, 'English name', en)),
    h('h4', {}, 'Other names (optional)'),
    extra,
    h('button', { type: 'button', class: 'small', onclick: () => { draft.extra.push(['', '']); drawExtra(); } }, icon('plus', 14), 'Add a language'),
    h('h4', {}, 'Flag'), flagBox,
    h('h4', {}, 'Outline'),
    h('div', { class: 'row' }, gen,
      h('button', { type: 'button', onclick: () => svgFile.click() }, icon('upload', 16), 'or upload an SVG…'), svgFile),
    h('details', {}, h('summary', {}, 'Territories and special cases'),
      h('p', { class: 'hint' }, 'Overseas land is part of some countries (France, Netherlands…): give a bounding box to keep only the main land, e.g. ',
        h('code', {}, '-6 41 10 52'), ' for metropolitan France. The ISO alpha-3 code is only needed when the two-letter code is not found.'),
      h('div', { class: 'row' }, h('label', {}, 'ISO alpha-3', a3), h('label', {}, 'Bounding box (lon min, lat min, lon max, lat max)', bbox))),
    preview, status,
    h('div', { class: 'row' }, submit, h('button', { type: 'button', onclick: () => { adding = false; renderBrowseTab(root, ctx); } }, 'Cancel')));
}
