import { parseCsv, emptyCsv, serializeCsv } from './csv.js';
import { logoRepoPath, validateNetwork, validateRows, validateRules } from './validate.js';
import { declareShapes, parseShapesFile, serializeShapes, traficInfo, validateShapes } from './shapes.js';

export const state = {
  token: null,
  user: null,
  tree: new Set(),        // every file path of the repository
  countries: {},          // code -> {name}
  networks: [],           // [{country, folder, id}]
  net: null,              // {country, folder, id, isNew}
  original: {},           // file name -> original text (null when the file does not exist)
  csv: emptyCsv(),
  rules: {},
  feeds: [],
  trafic: null,           // {companyName, city, companyLogo, gtfsRTUrl} (new networks only)
  uploads: new Map(),     // repository path -> {bytes, ext}
  shapes: emptyShapes(),  // line paths of the network (loaded when the Shapes tab opens)
};

function emptyShapes() {
  return { loaded: false, path: 'shapes.geojson', features: [], original: null, traficText: null, ids: new Map(), declared: null, external: false };
}

const listeners = new Set();
/** Registers a callback run each time the work changes. */
export const subscribe = (fn) => listeners.add(fn);
export const notify = () => listeners.forEach((fn) => fn());

export const FILES = { csv: 'lines_picto.csv', rules: 'rules.json', transitous: 'transitous.json', trafic: 'trafic.json' };

export const networkDir = () => `logo/${state.net.country}/${state.net.folder}`;
export const hasFile = (path) => state.tree.has(path) || state.uploads.has(path);

export function indexRepository(tree) {
  state.tree = tree;
  const nets = [];
  const countries = new Set();
  for (const p of tree) {
    const m = /^logo\/([a-z]{2})\/country\.json$/.exec(p);
    if (m) countries.add(m[1]);
    const n = /^logo\/([a-z]{2})\/([^/]+)\/(lines_picto\.csv|trafic\.json|transitous\.json|rules\.json)$/.exec(p);
    if (n && !nets.some((x) => x.country === n[1] && x.folder === n[2])) {
      nets.push({ country: n[1], folder: n[2], id: `${n[1]}-${n[2]}` });
    }
  }
  state.networks = nets.sort((a, b) => a.id.localeCompare(b.id));
  for (const cc of [...countries].sort()) state.countries[cc] ??= { name: cc };
}

function resetWork() {
  state.original = {};
  state.csv = emptyCsv();
  state.rules = {};
  state.feeds = [];
  state.trafic = null;
  state.uploads = new Map();
  state.shapes = emptyShapes();
}

export async function openNetwork(gh, country, folder) {
  resetWork();
  state.net = { country, folder, id: `${country}-${folder}`, isNew: false };
  const dir = networkDir();
  const [csv, rules, transitous] = await Promise.all(
    Object.values(FILES).slice(0, 3).map((f) => gh.readText(`${dir}/${f}`)));
  state.original = { csv, rules, transitous };
  state.csv = csv === null ? emptyCsv() : parseCsv(csv);
  state.rules = rules === null ? {} : JSON.parse(rules);
  state.feeds = transitous === null ? [] : (JSON.parse(transitous).feeds || []);
}

/** Loads trafic.json and the line paths of the current network (once). */
export async function loadShapes(gh) {
  const s = state.shapes;
  if (s.loaded) return;
  if (state.net.isNew) { s.loaded = true; return; }
  const dir = networkDir();
  s.traficText = await gh.readText(`${dir}/${FILES.trafic}`);
  if (s.traficText !== null) {
    const info = traficInfo(s.traficText);
    s.ids = info.ids;
    s.declared = info.declared;
    if (info.declared && /^[a-z][a-z0-9+.-]*:\/\//i.test(info.declared)) s.external = true;
    else if (info.declared) s.path = info.declared.replace(/^\//, '');
  }
  if (!s.external) {
    const full = s.path.startsWith('logo/') ? s.path : `${dir}/${s.path}`;
    s.original = await gh.readText(full);
    if (s.original !== null) s.features = parseShapesFile(s.original);
  }
  s.loaded = true;
}

export function createNetwork(country, folder) {
  resetWork();
  state.net = { country, folder, id: `${country}-${folder}`, isNew: true };
  state.original = { csv: null, rules: null, transitous: null };
}

// ---- Output files -----------------------------------------------------------

export function cleanRules(rules) {
  const out = {};
  for (const [k, v] of Object.entries(rules)) {
    const empty = v === '' || v === undefined || v === null
      || (Array.isArray(v) && v.length === 0)
      || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
    if (!empty) out[k] = v;
  }
  return out;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const json = (value, indent = 2) => `${JSON.stringify(value, null, indent)}\n`;

function referencedLogos() {
  const dir = networkDir();
  const refs = new Set();
  const add = (v) => { const p = logoRepoPath(v, dir); if (p) refs.add(p); };
  state.csv.rows.forEach((r) => add(r.fields[3]));
  (state.rules.brands || []).forEach((b) => add(b.logo));
  Object.values(state.rules.modeLogos || {}).forEach(add);
  if (state.trafic) add(state.trafic.companyLogo);
  return refs;
}

/** Files that differ from the repository. */
export function computeChanges() {
  if (!state.net) return [];
  const dir = networkDir();
  const changes = [];
  const push = (name, text, existed) => changes.push({ path: `${dir}/${name}`, text, kind: existed ? 'modified' : 'added' });

  const csvText = serializeCsv(state.csv);
  if (state.csv.rows.length && csvText !== state.original.csv) push(FILES.csv, csvText, state.original.csv !== null);

  const rules = cleanRules(state.rules);
  const rulesBefore = state.original.rules === null ? {} : JSON.parse(state.original.rules);
  if (!sameJson(rules, cleanRules(rulesBefore))) {
    if (Object.keys(rules).length === 0) changes.push({ path: `${dir}/${FILES.rules}`, remove: true, kind: 'removed' });
    else push(FILES.rules, json(rules), state.original.rules !== null);
  }

  const feedsBefore = state.original.transitous === null ? [] : (JSON.parse(state.original.transitous).feeds || []);
  if (state.feeds.length && !sameJson(state.feeds, feedsBefore)) {
    push(FILES.transitous, json({ feeds: state.feeds }), state.original.transitous !== null);
  }

  if (state.net.isNew && state.trafic) {
    const t = state.trafic;
    const entry = { companyId: state.net.id };
    if (t.companyName) entry.companyName = t.companyName;
    if (t.city) entry.city = t.city;
    entry.companyLogo = t.companyLogo || '';
    if (t.gtfsRTUrl) entry.gtfsRTUrl = t.gtfsRTUrl;
    entry.lines = [];
    push(FILES.trafic, json(entry, 4), false);
  }

  const s = state.shapes;
  if (s.loaded && !s.external && !state.net.isNew) {
    const text = serializeShapes(s.features);
    const shapesPath = s.path.startsWith('logo/') ? s.path : `${dir}/${s.path}`;
    if (text !== (s.original === null ? '' : s.original.replace(/\r\n/g, '\n'))) {
      if (!s.features.length) changes.push({ path: shapesPath, remove: true, kind: 'removed' });
      else changes.push({ path: shapesPath, text, kind: s.original === null ? 'added' : 'modified' });
    }
    if (s.features.length && s.traficText !== null && !s.declared) {
      const declared = declareShapes(s.traficText, s.path);
      if (declared.text) changes.push({ path: `${dir}/${FILES.trafic}`, text: declared.text, kind: 'modified' });
    }
  }

  for (const path of referencedLogos()) {
    const up = state.uploads.get(path);
    if (up) changes.push({ path, bytes: up.bytes, kind: state.tree.has(path) ? 'modified' : 'added' });
  }
  return changes;
}

/** Blocking errors and non-blocking warnings of the current work. */
export function collectProblems() {
  const errors = [];
  const warnings = [];
  if (!state.net) return { errors, warnings };
  const dir = networkDir();
  const ids = new Set(state.networks.map((n) => n.id));
  const net = { country: state.net.country, folder: state.net.folder, feeds: state.feeds, isNew: state.net.isNew };
  errors.push(...validateNetwork(net, ids));
  errors.push(...validateRows(state.csv.rows, state.net.id, dir, hasFile).map((e) => `lines: ${e}`));
  errors.push(...validateRules(cleanRules(state.rules), dir, hasFile).map((e) => `rules: ${e}`));
  if (state.trafic) {
    if (!state.trafic.companyLogo) errors.push('alerts page: a network logo is required');
    else if (!hasFile(logoRepoPath(state.trafic.companyLogo, dir))) errors.push('alerts page: network logo not found');
    if (state.trafic.gtfsRTUrl && !/^https?:\/\//.test(state.trafic.gtfsRTUrl)) errors.push('alerts page: the GTFS-RT URL must start with http(s)://');
  }
  const s = state.shapes;
  if (s.loaded && !s.external && s.features.length) {
    if (s.traficText === null) errors.push('shapes: paths belong to lines of trafic.json, and this network has none');
    else {
      const size = new TextEncoder().encode(serializeShapes(s.features)).length;
      errors.push(...validateShapes(s.features, s.ids, size).map((e) => `shapes: ${e}`));
      if (!s.declared) {
        const declared = declareShapes(s.traficText, s.path);
        if (declared.error) errors.push(`shapes: ${declared.error}`);
        else if (declared.reformatted) warnings.push('trafic.json will be reformatted when "shapes" is declared in it');
      }
    }
  }
  for (const c of computeChanges()) {
    if (c.bytes && c.kind === 'modified') warnings.push(`${c.path} replaces an existing image`);
  }
  const used = referencedLogos();
  for (const path of state.uploads.keys()) {
    if (!used.has(path)) warnings.push(`${path} is uploaded but not used: it will not be sent`);
  }
  return { errors, warnings };
}
