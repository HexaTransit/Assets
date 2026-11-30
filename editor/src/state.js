import { parseCsv, emptyCsv, serializeCsv } from './csv.js';
import { logoRepoPath, validateNetwork, validateRows, validateRules } from './validate.js';
import { parseShapesFile, serializeShapes, traficInfo, validateShapes } from './shapes.js';
import { HEADER_KEYS, patchTrafic, readHeader } from './network-file.js';
import { countryJson, validateCountry } from './country.js';

// The pull request is built from everything done in the session:
//  - `drafts`: one work object per network opened or created (edited lines, rules, feeds, paths…);
//  - `newCountries`: countries to create (country.json, flag, outline);
//  - `deletedNetworks` / `deletedCountries`: deletions, undone with restore*();
//  - `uploads`: images added, by repository path.
// `state.net`, `state.csv`… are shortcuts to the network being edited (`state.work`).

export const state = {
  token: null,
  user: null,
  tree: new Set(),            // every file path of the repository
  countries: {},              // code -> {name}
  networks: [],               // networks of the repository: [{country, folder, id}]
  uploads: new Map(),         // repository path -> {bytes, ext}
  work: null,                 // network being edited
  drafts: new Map(),          // network id -> work
  newCountries: new Map(),    // code -> {names, flag: Uint8Array|null, shape: string|null}
  deletedNetworks: new Set(), // network ids
  deletedCountries: new Set(),// country codes
  baseCommit: null,           // commit of the base branch when the session started
  baseShas: new Map(),        // path -> blob id of the files as they were when they were read
  pr: null,                   // pull request opened from this work: {number, url, branch, headSha, state}
};

function emptyShapes() {
  return { loaded: false, path: 'shapes.geojson', features: [], original: null, traficText: null, ids: new Map(), declared: null, external: false };
}

export function newWork(net, original = { csv: null, rules: null, transitous: null }) {
  // traficText: undefined = not loaded yet, null = the network has no trafic.json
  return { net, original, csv: emptyCsv(), rules: {}, feeds: [], trafic: null, traficText: net.isNew ? null : undefined, traficBase: null, shapes: emptyShapes() };
}

for (const key of ['net', 'original', 'csv', 'rules', 'feeds', 'trafic', 'shapes']) {
  Object.defineProperty(state, key, {
    get: () => state.work?.[key],
    set: (value) => { state.work[key] = value; },
    enumerable: true,
    configurable: true,
  });
}

const listeners = new Set();
/** Registers a callback run each time the work changes. */
export const subscribe = (fn) => listeners.add(fn);
export const notify = () => listeners.forEach((fn) => fn());

export const FILES = { csv: 'lines_picto.csv', rules: 'rules.json', transitous: 'transitous.json', trafic: 'trafic.json' };

export const networkDir = (w = state.work) => `logo/${w.net.country}/${w.net.folder}`;

const countryOfPath = (p) => /^logo\/([a-z]{2})\//.exec(p)?.[1];
const networkOfPath = (p) => { const m = /^logo\/([a-z]{2})\/([^/]+)\//.exec(p); return m ? `${m[1]}-${m[2]}` : null; };
export const isDeleted = (path) => state.deletedCountries.has(countryOfPath(path)) || state.deletedNetworks.has(networkOfPath(path));
export const hasFile = (path) => (state.tree.has(path) && !isDeleted(path)) || state.uploads.has(path);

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

// ---- Browsing ---------------------------------------------------------------

const filesUnder = (prefix) => [...state.tree].filter((p) => p.startsWith(prefix));

/** Countries of the repository and countries to create, sorted by code. */
export function listCountries() {
  const repo = Object.keys(state.countries).filter((cc) => state.tree.has(`logo/${cc}/country.json`));
  const out = repo.map((cc) => ({ code: cc, name: state.countries[cc].name, isNew: false, deleted: state.deletedCountries.has(cc) }));
  for (const [cc, c] of state.newCountries) out.push({ code: cc, name: c.names.en || cc, isNew: true, deleted: false });
  return out.sort((a, b) => a.code.localeCompare(b.code));
}

/** Networks of a country: those of the repository (deleted ones included, marked) and the new ones. */
export function listNetworks(cc) {
  const repo = state.networks.filter((n) => n.country === cc)
    .map((n) => ({ ...n, isNew: false, deleted: state.deletedNetworks.has(n.id) || state.deletedCountries.has(cc) }));
  const fresh = [...state.drafts.values()].filter((w) => w.net.isNew && w.net.country === cc)
    .map((w) => ({ ...w.net, deleted: false }));
  return [...repo, ...fresh].sort((a, b) => a.folder.localeCompare(b.folder));
}

export const networkFileCount = (id) => { const [cc, ...rest] = id.split('-'); return filesUnder(`logo/${cc}/${rest.join('-')}/`).length; };
export const countryFileCount = (cc) => filesUnder(`logo/${cc}/`).length;

/** Remembers the blob id of a file we just read, to notice later if it changed on the base branch. */
function markBase(gh, path) {
  if (!gh.shas?.size) return;
  const sha = gh.shas.get(path);
  if (sha) state.baseShas.set(path, sha); else state.baseShas.delete(path);
}

// ---- Networks ---------------------------------------------------------------

export async function openNetwork(gh, country, folder) {
  const id = `${country}-${folder}`;
  if (state.drafts.has(id)) { state.work = state.drafts.get(id); return; }
  const w = newWork({ country, folder, id, isNew: false });
  const dir = networkDir(w);
  const [csv, rules, transitous] = await Promise.all(
    [FILES.csv, FILES.rules, FILES.transitous].map((f) => gh.readText(`${dir}/${f}`)));
  w.original = { csv, rules, transitous };
  for (const f of [FILES.csv, FILES.rules, FILES.transitous]) markBase(gh, `${dir}/${f}`);
  w.csv = csv === null ? emptyCsv() : parseCsv(csv);
  w.rules = rules === null ? {} : JSON.parse(rules);
  w.feeds = transitous === null ? [] : (JSON.parse(transitous).feeds || []);
  state.drafts.set(id, w);
  state.work = w;
}

export function createNetwork(country, folder) {
  const id = `${country}-${folder}`;
  if (!state.drafts.has(id)) state.drafts.set(id, newWork({ country, folder, id, isNew: true }));
  state.work = state.drafts.get(id);
}

export const closeNetwork = () => { state.work = null; };

/** Loads trafic.json of the current network (once): the header (name, city, logo, alerts URL) becomes editable. */
export async function loadTrafic(gh) {
  const w = state.work;
  if (w.traficText !== undefined) return;
  w.traficText = await gh.readText(`${networkDir(w)}/${FILES.trafic}`);
  markBase(gh, `${networkDir(w)}/${FILES.trafic}`);
  if (w.traficText === null) return;
  const header = readHeader(w.traficText, w.net.id);
  if (!header) return;
  w.traficBase = Object.fromEntries(HEADER_KEYS.map((k) => [k, header[k]]));
  w.trafic = { ...w.traficBase };
}

/** Loads trafic.json and the line paths of the current network (once). */
export async function loadShapes(gh) {
  const s = state.shapes;
  if (s.loaded) return;
  if (state.net.isNew) { s.loaded = true; return; }
  const dir = networkDir();
  await loadTrafic(gh);
  s.traficText = state.work.traficText ?? null;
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
    markBase(gh, full);
    if (s.original !== null) s.features = parseShapesFile(s.original);
  }
  s.loaded = true;
}

export function deleteNetwork(id) {
  const draft = state.drafts.get(id);
  state.drafts.delete(id);
  if (!draft?.net.isNew) state.deletedNetworks.add(id);
  if (state.work?.net.id === id) state.work = null;
}
export const restoreNetwork = (id) => state.deletedNetworks.delete(id);

// ---- Countries --------------------------------------------------------------

export function addCountry(code, names) {
  state.newCountries.set(code, { names, flag: null, shape: null });
  return state.newCountries.get(code);
}

export function deleteCountry(cc) {
  for (const [id, w] of [...state.drafts]) if (w.net.country === cc) state.drafts.delete(id);
  if (state.work?.net.country === cc) state.work = null;
  if (state.newCountries.has(cc)) state.newCountries.delete(cc);
  else state.deletedCountries.add(cc);
}
export const restoreCountry = (cc) => state.deletedCountries.delete(cc);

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

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const json = (value, indent = 2) => `${JSON.stringify(value, null, indent)}\n`;

function referencedLogos(w) {
  const dir = networkDir(w);
  const refs = new Set();
  const add = (v) => { const p = logoRepoPath(v, dir); if (p) refs.add(p); };
  w.csv.rows.forEach((r) => add(r.fields[3]));
  (w.rules.brands || []).forEach((b) => add(b.logo));
  Object.values(w.rules.modeLogos || {}).forEach(add);
  if (w.trafic) add(w.trafic.companyLogo);
  return refs;
}

/** trafic.json of an existing network after the edits of its header and the declaration of its paths. */
function traficPatch(w) {
  const updates = {};
  if (w.trafic && w.traficBase) for (const k of HEADER_KEYS) if (w.trafic[k] !== w.traficBase[k]) updates[k] = w.trafic[k];
  const s = w.shapes;
  if (s.loaded && !s.external && s.features.length && !s.declared) updates.shapes = s.path;
  if (!Object.keys(updates).length) return null;
  return patchTrafic(w.traficText, updates, w.net.id);
}

/** Files of one network that differ from the repository. */
function workChanges(w) {
  const dir = networkDir(w);
  const changes = [];
  const push = (name, text, existed) => changes.push({ path: `${dir}/${name}`, text, kind: existed ? 'modified' : 'added' });

  const csvText = serializeCsv(w.csv);
  if (w.csv.rows.length && csvText !== w.original.csv) push(FILES.csv, csvText, w.original.csv !== null);

  const rules = cleanRules(w.rules);
  const rulesBefore = w.original.rules === null ? {} : JSON.parse(w.original.rules);
  if (!sameJson(rules, cleanRules(rulesBefore))) {
    if (Object.keys(rules).length === 0) changes.push({ path: `${dir}/${FILES.rules}`, remove: true, kind: 'removed' });
    else push(FILES.rules, json(rules), w.original.rules !== null);
  }

  const feedsBefore = w.original.transitous === null ? [] : (JSON.parse(w.original.transitous).feeds || []);
  if (w.feeds.length && !sameJson(w.feeds, feedsBefore)) {
    push(FILES.transitous, json({ feeds: w.feeds }), w.original.transitous !== null);
  }

  const editing = typeof w.traficText === 'string';
  if (w.trafic && !editing) {
    const t = w.trafic;
    const entry = { companyId: w.net.id };
    if (t.companyName) entry.companyName = t.companyName;
    if (t.city) entry.city = t.city;
    entry.companyLogo = t.companyLogo || '';
    if (t.gtfsRTUrl) entry.gtfsRTUrl = t.gtfsRTUrl;
    entry.lines = [];
    push(FILES.trafic, json(entry, 4), false);
  }

  const s = w.shapes;
  if (s.loaded && !s.external && !w.net.isNew) {
    const text = serializeShapes(s.features);
    const shapesPath = s.path.startsWith('logo/') ? s.path : `${dir}/${s.path}`;
    if (text !== (s.original === null ? '' : s.original.replace(/\r\n/g, '\n'))) {
      if (!s.features.length) changes.push({ path: shapesPath, remove: true, kind: 'removed' });
      else changes.push({ path: shapesPath, text, kind: s.original === null ? 'added' : 'modified' });
    }
  }

  if (editing) {
    const patched = traficPatch(w);
    if (patched?.text && patched.changed) changes.push({ path: `${dir}/${FILES.trafic}`, text: patched.text, kind: 'modified' });
  }

  for (const path of referencedLogos(w)) {
    const up = state.uploads.get(path);
    if (up) changes.push({ path, bytes: up.bytes, kind: state.tree.has(path) ? 'modified' : 'added' });
  }
  return changes;
}

/** Everything the pull request will contain. */
export function computeChanges() {
  const out = [];
  const seen = new Set();
  const add = (c) => { if (!seen.has(c.path)) { seen.add(c.path); out.push(c); } };

  for (const [cc, c] of state.newCountries) {
    add({ path: `logo/${cc}/country.json`, text: countryJson({ code: cc, names: c.names }), kind: 'added' });
    if (c.flag) add({ path: `logo/${cc}/flag.png`, bytes: c.flag, kind: 'added' });
    if (c.shape) add({ path: `logo/${cc}/shape.svg`, text: c.shape, kind: 'added' });
  }
  for (const cc of state.deletedCountries) filesUnder(`logo/${cc}/`).forEach((path) => add({ path, remove: true, kind: 'removed' }));
  for (const id of state.deletedNetworks) {
    const n = state.networks.find((x) => x.id === id);
    if (n && !state.deletedCountries.has(n.country)) {
      filesUnder(`logo/${n.country}/${n.folder}/`).forEach((path) => add({ path, remove: true, kind: 'removed' }));
    }
  }
  for (const w of state.drafts.values()) workChanges(w).forEach(add);
  return out;
}

function workProblems(w, changes) {
  const errors = [];
  const warnings = [];
  const dir = networkDir(w);
  const ids = new Set(state.networks.map((n) => n.id));
  const feedsChanged = changes.some((c) => c.path.endsWith(`/${FILES.transitous}`));
  if (w.net.isNew || feedsChanged) {
    errors.push(...validateNetwork({ country: w.net.country, folder: w.net.folder, feeds: w.feeds, isNew: w.net.isNew }, ids));
  }
  errors.push(...validateRows(w.csv.rows, w.net.id, dir, hasFile).map((e) => `lines: ${e}`));
  errors.push(...validateRules(cleanRules(w.rules), dir, hasFile).map((e) => `rules: ${e}`));
  if (w.trafic) {
    if (!w.trafic.companyLogo) errors.push('network logo is required');
    else { const p = logoRepoPath(w.trafic.companyLogo, dir); if (p && !hasFile(p)) errors.push(`network logo not found (${p})`); }
    if (w.trafic.gtfsRTUrl && !/^https?:\/\//.test(w.trafic.gtfsRTUrl)) errors.push('the GTFS-RT URL must start with http(s)://');
  }
  const s = w.shapes;
  if (s.loaded && !s.external && s.features.length) {
    if (s.traficText === null) errors.push('shapes: paths belong to lines of trafic.json, and this network has none');
    else {
      const size = new TextEncoder().encode(serializeShapes(s.features)).length;
      errors.push(...validateShapes(s.features, s.ids, size).map((e) => `shapes: ${e}`));
    }
  }
  if (typeof w.traficText === 'string') {
    const patched = traficPatch(w);
    if (patched?.error) errors.push(`trafic.json: ${patched.error}`);
    else if (patched?.changed && patched.reformatted) warnings.push('trafic.json will be reformatted (its layout is not the usual one)');
  }
  return { errors, warnings };
}

/** Blocking errors and non-blocking warnings of the whole session. */
export function collectProblems() {
  const errors = [];
  const warnings = [];
  const repoCodes = new Set(Object.keys(state.countries));

  for (const [cc, c] of state.newCountries) {
    errors.push(...validateCountry({ code: cc, names: c.names, flagValid: Boolean(c.flag), shape: c.shape }, repoCodes).map((e) => `country ${cc}: ${e}`));
  }
  for (const cc of state.deletedCountries) {
    warnings.push(`country ${cc} will be deleted with its ${state.networks.filter((n) => n.country === cc).length} network(s) and ${countryFileCount(cc)} file(s)`);
  }
  for (const id of state.deletedNetworks) {
    if (!state.deletedCountries.has(id.split('-')[0])) warnings.push(`network ${id} will be deleted with its ${networkFileCount(id)} file(s)`);
  }

  const used = new Set();
  for (const w of state.drafts.values()) {
    referencedLogos(w).forEach((p) => used.add(p));
    const changes = workChanges(w);
    if (!changes.length && !w.net.isNew) continue;
    const p = workProblems(w, changes);
    errors.push(...p.errors.map((e) => `${w.net.id}: ${e}`));
    warnings.push(...p.warnings.map((e) => `${w.net.id}: ${e}`));
    for (const c of changes) if (c.bytes && c.kind === 'modified') warnings.push(`${c.path} replaces an existing image`);
  }
  for (const path of state.uploads.keys()) {
    if (!used.has(path)) warnings.push(`${path} is uploaded but not used: it will not be sent`);
  }
  return { errors, warnings };
}

/** Summary of what the pull request does, for its title and description. */
export function summarize(changes = computeChanges()) {
  const nets = new Map();
  for (const w of state.drafts.values()) if (workChanges(w).length) nets.set(w.net.id, w.net.isNew ? 'added' : 'updated');
  return {
    countriesAdded: [...state.newCountries.keys()],
    countriesDeleted: [...state.deletedCountries],
    networksAdded: [...nets].filter(([, k]) => k === 'added').map(([id]) => id),
    networksUpdated: [...nets].filter(([, k]) => k === 'updated').map(([id]) => id),
    networksDeleted: [...state.deletedNetworks].filter((id) => !state.deletedCountries.has(id.split('-')[0])),
    files: changes.length,
  };
}

// ---- Drafts -----------------------------------------------------------------

const DRAFT_VERSION = 1;

/** Everything needed to get the work back after a reload (stored with the structured clone of IndexedDB). */
export function snapshotState() {
  return {
    version: DRAFT_VERSION,
    savedAt: Date.now(),
    baseCommit: state.baseCommit,
    baseShas: [...state.baseShas],
    drafts: [...state.drafts],
    uploads: [...state.uploads].map(([path, up]) => [path, { bytes: up.bytes, ext: up.ext }]),
    newCountries: [...state.newCountries],
    deletedNetworks: [...state.deletedNetworks],
    deletedCountries: [...state.deletedCountries],
    current: state.work?.net.id ?? null,
    pr: state.pr,
  };
}

/** Number of files of the pull request a snapshot would give back (0 for an unusable snapshot). */
export function restoreState(snapshot) {
  if (!snapshot || snapshot.version !== DRAFT_VERSION) return false;
  state.drafts = new Map(snapshot.drafts);
  state.uploads = new Map(snapshot.uploads);
  state.newCountries = new Map(snapshot.newCountries);
  state.deletedNetworks = new Set(snapshot.deletedNetworks);
  state.deletedCountries = new Set(snapshot.deletedCountries);
  state.baseShas = new Map(snapshot.baseShas);
  state.pr = snapshot.pr ?? null;
  state.work = snapshot.current ? state.drafts.get(snapshot.current) ?? null : null;
  return true;
}

/** Paths of the pull request that changed on the base branch since `baseShas` (a file added since counts too). */
export function staleFiles(currentShas, changes = computeChanges()) {
  return changes.map((c) => c.path).filter((p) => (state.baseShas.get(p) ?? null) !== (currentShas.get(p) ?? null));
}
