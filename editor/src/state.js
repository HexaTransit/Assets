import { parseCsv, emptyCsv, serializeCsv, retargetRows } from './csv.js';
import { FOLDER_RE, logoRepoPath, validateNetwork, validateRows, validateRules } from './validate.js';
import { parseShapesFile, serializeShapes, traficInfo, validateShapes } from './shapes.js';
import { HEADER_KEYS, patchTrafic, readHeader, readLines } from './network-file.js';
import { lineIdsOf, validateGroups } from './groups.js';
import { countryJson, validateCountry, validateNames, validateShapeSvg } from './country.js';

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
  countryEdits: new Map(),    // code of an existing country -> {names, flag: Uint8Array|null, shape: string|null}
  renames: new Map(),         // id of a renamed network -> its new id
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
  // groups: line groups of the alerts page (null until trafic.json is read); groupsBase: as they are in the repository
  return { net, original, csv: emptyCsv(), rules: {}, feeds: [], trafic: null, traficText: net.isNew ? null : undefined, traficBase: null, groups: net.isNew ? [] : null, groupsBase: null, shapes: emptyShapes() };
}

for (const key of ['net', 'original', 'csv', 'rules', 'feeds', 'trafic', 'traficText', 'traficBase', 'groups', 'groupsBase', 'shapes']) {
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
/** Path of an existing file of the repository that `path` stands for (a renamed network keeps its files under the old folder). */
export function existingPath(path) {
  for (const w of state.drafts.values()) {
    const from = w.net.renamedFrom;
    if (!from) continue;
    const newDir = `${networkDir(w)}/`;
    if (path.startsWith(newDir)) {
      const old = `logo/${w.net.country}/${w.net.oldFolder}/${path.slice(newDir.length)}`;
      return state.tree.has(old) && !isDeleted(old) ? old : null;
    }
  }
  return state.tree.has(path) && !isDeleted(path) ? path : null;
}
export const hasFile = (path) => existingPath(path) !== null || state.uploads.has(path);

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
  for (const c of out) { const e = state.countryEdits.get(c.code); if (e) { c.name = e.names.en || c.name; c.edited = true; } }
  return out.sort((a, b) => a.code.localeCompare(b.code));
}

/** Networks of a country: those of the repository (deleted ones included, marked) and the new ones. */
export function listNetworks(cc) {
  const repo = state.networks.filter((n) => n.country === cc)
    .map((n) => ({ ...n, isNew: false, deleted: state.deletedNetworks.has(n.id) || state.deletedCountries.has(cc), renamedTo: state.renames.get(n.id) || null }));
  const fresh = [...state.drafts.values()].filter((w) => (w.net.isNew || w.net.renamedFrom) && w.net.country === cc)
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
  w.groups = structuredClone(readLines(w.traficText, w.net.id) ?? []);
  w.groupsBase = structuredClone(w.groups);
}

/** Loads trafic.json and the line paths of the current network (once). */
export async function loadShapes(gh) {
  const s = state.shapes;
  if (s.loaded) return;
  if (state.net.isNew) { s.loaded = true; s.ids = lineIdsOf(state.work.groups); return; }
  const dir = networkDir();
  await loadTrafic(gh);
  s.traficText = state.work.traficText ?? null;
  if (s.traficText !== null) {
    const info = traficInfo(s.traficText);
    s.ids = state.work.groups ? lineIdsOf(state.work.groups) : info.ids;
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

/**
 * Renames the folder of a network (its id changes: `fr-old` -> `fr-new`). The files move without being read again;
 * `agency_id` of lines_picto.csv and `companyId` of trafic.json follow. Returns an error message, or null.
 */
export async function renameNetwork(gh, id, newFolder) {
  const [country, ...rest] = id.split('-');
  const oldFolder = rest.join('-');
  const newId = `${country}-${newFolder}`;
  if (!FOLDER_RE.test(newFolder)) return 'Use lowercase letters, digits and dashes.';
  if (listNetworks(country).some((n) => n.folder === newFolder && !n.deleted)) return `The network ${newId} already exists.`;
  await openNetwork(gh, country, oldFolder);
  const w = state.work;
  if (w.net.isNew || w.net.renamedFrom) return 'Only a network of the repository can be renamed (once).';
  await loadTrafic(gh);
  await loadShapes(gh);
  if (w.shapes.path.startsWith('logo/')) return 'The paths of this network are declared with a full path: rename it by hand.';
  const oldDir = `logo/${country}/${oldFolder}`;
  const newDir = `logo/${country}/${newFolder}`;
  for (const [path, up] of [...state.uploads]) {
    if (path.startsWith(`${oldDir}/`)) { state.uploads.delete(path); state.uploads.set(`${newDir}/${path.slice(oldDir.length + 1)}`, up); }
  }
  state.drafts.delete(id);
  w.net = { country, folder: newFolder, id: newId, isNew: false, renamedFrom: id, oldFolder };
  retargetRows(w.csv, newId);
  state.drafts.set(newId, w);
  state.renames.set(id, newId);
  state.work = w;
  return null;
}

/** Gives a renamed network its old name back (what was edited after the rename is lost). */
export function cancelRename(newId) {
  const w = state.drafts.get(newId);
  if (!w?.net.renamedFrom) return;
  const oldDir = `logo/${w.net.country}/${w.net.oldFolder}`;
  const newDir = networkDir(w);
  for (const [path, up] of [...state.uploads]) {
    if (path.startsWith(`${newDir}/`)) { state.uploads.delete(path); state.uploads.set(`${oldDir}/${path.slice(newDir.length + 1)}`, up); }
  }
  state.renames.delete(w.net.renamedFrom);
  state.drafts.delete(newId);
  if (state.work === w) state.work = null;
}

export function deleteNetwork(id) {
  const draft = state.drafts.get(id);
  if (draft?.net.renamedFrom) { const old = draft.net.renamedFrom; cancelRename(id); state.deletedNetworks.add(old); return; }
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

/** Changes the names, the flag and / or the outline of an existing country (nothing to change removes the edit). */
export function editCountry(cc, { names, flag, shape }) {
  const info = state.countries[cc]?.info;
  if (info && sameObject(info.name, names) && !flag && !shape) state.countryEdits.delete(cc);
  else state.countryEdits.set(cc, { names, flag: flag || null, shape: shape || null });
}

export function deleteCountry(cc) {
  state.countryEdits.delete(cc);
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
const sameObject = (a, b) => sameJson(Object.entries(a || {}).sort(), Object.entries(b || {}).sort());
const json = (value, indent = 2) => `${JSON.stringify(value, null, indent)}\n`;

function referencedLogos(w) {
  const dir = networkDir(w);
  const refs = new Set();
  const add = (v) => { const p = logoRepoPath(v, dir); if (p) refs.add(p); };
  w.csv.rows.forEach((r) => add(r.fields[3]));
  (w.rules.brands || []).forEach((b) => add(b.logo));
  Object.values(w.rules.modeLogos || {}).forEach(add);
  if (w.trafic) add(w.trafic.companyLogo);
  for (const group of w.groups || []) {
    for (const item of group) {
      if (typeof item.logo === 'string') add(item.logo);          // header of a group
      if (typeof item.lineLogo === 'string') add(item.lineLogo);
      if (typeof item.lineLogoDark === 'string') add(item.lineLogoDark);
    }
  }
  return refs;
}

/** trafic.json of an existing network after the edits of its header and the declaration of its paths. */
function traficPatch(w) {
  const updates = {};
  if (w.trafic && w.traficBase) for (const k of HEADER_KEYS) if (w.trafic[k] !== w.traficBase[k]) updates[k] = w.trafic[k];
  if (w.net.renamedFrom) updates.companyId = w.net.id;
  if (w.groups && w.groupsBase && !sameJson(w.groups, w.groupsBase)) updates.lines = w.groups;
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
    if (w.shapes.loaded && w.shapes.features.length) entry.shapes = w.shapes.path;
    entry.lines = w.groups ?? [];
    push(FILES.trafic, json(entry, 4), false);
  }

  const s = w.shapes;
  if (s.loaded && !s.external && (!w.net.isNew || w.trafic)) {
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

  if (w.net.renamedFrom) for (const c of changes) if (c.kind === 'modified') c.kind = 'added'; // everything is at a new path

  if (w.net.renamedFrom) {
    // Every other file of the old folder moves to the new one with its blob id (no download, no re-upload).
    const oldDir = `logo/${w.net.country}/${w.net.oldFolder}`;
    const written = new Set(changes.map((c) => c.path));
    for (const old of filesUnder(`${oldDir}/`)) {
      const moved = `${dir}/${old.slice(oldDir.length + 1)}`;
      if (!written.has(moved) && !state.uploads.has(moved)) {
        const sha = state.baseShas.get(old);
        if (sha) changes.push({ path: moved, fromSha: sha, kind: 'added', movedFrom: old });
      }
      changes.push({ path: old, remove: true, kind: 'removed' });
    }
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
  for (const [cc, e] of state.countryEdits) {
    if (state.deletedCountries.has(cc)) continue;
    const country = state.countries[cc];
    if (country?.info && !sameObject(country.info.name, e.names)) {
      const indent = /^\n?([ \t]+)"/m.exec(country.text || '')?.[1]?.length ?? 2;
      add({ path: `logo/${cc}/country.json`, text: `${JSON.stringify({ ...country.info, name: e.names }, null, indent)}\n`, kind: 'modified' });
    }
    if (e.flag) add({ path: `logo/${cc}/flag.png`, bytes: e.flag, kind: 'modified' });
    if (e.shape) add({ path: `logo/${cc}/shape.svg`, text: e.shape, kind: 'modified' });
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
  if (w.groups && (typeof w.traficText === 'string' || w.trafic)) {
    const g = validateGroups(w.groups, w.groupsBase, dir, hasFile);
    errors.push(...g.errors.map((e) => `alerts: ${e}`));
    warnings.push(...g.warnings.map((e) => `alerts: ${e}`));
  }
  const s = w.shapes;
  if (s.loaded && !s.external && s.features.length) {
    if (s.traficText === null && !(w.net.isNew && w.trafic)) errors.push('shapes: paths belong to lines of trafic.json, and this network has none');
    else {
      const size = new TextEncoder().encode(serializeShapes(s.features)).length;
      errors.push(...validateShapes(s.features, w.groups ? lineIdsOf(w.groups) : s.ids, size).map((e) => `shapes: ${e}`));
    }
  }
  if (typeof w.traficText === 'string') {
    const patched = traficPatch(w);
    if (patched?.error) errors.push(`trafic.json: ${patched.error}`);
    else if (patched?.changed && patched.reformatted) warnings.push('trafic.json will be reformatted (its layout is not the usual one)');
  }
  if (w.net.renamedFrom) {
    const old = `logo/${w.net.country}/${w.net.oldFolder}/`;
    const texts = { 'lines_picto.csv': w.original.csv, 'rules.json': w.original.rules, 'transitous.json': w.original.transitous, 'trafic.json': w.traficText };
    const mentions = Object.entries(texts).filter(([, t]) => typeof t === 'string' && t.includes(old)).map(([n]) => n);
    if (mentions.length) warnings.push(`${mentions.join(', ')} mention the old folder (${old}): update those paths by hand`);
    warnings.push(`renamed from ${w.net.renamedFrom}: the app uses the network id (favourites, alerts…); rename a network to fix a mistake, not to restyle it`);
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
  for (const [cc, e] of state.countryEdits) {
    errors.push(...validateNames(e.names).map((m) => `country ${cc}: ${m}`));
    if (e.shape) { const m = validateShapeSvg(e.shape); if (m) errors.push(`country ${cc}: outline: ${m}`); }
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
    countriesEdited: [...state.countryEdits.keys()].filter((cc) => !state.deletedCountries.has(cc)),
    countriesDeleted: [...state.deletedCountries],
    networksAdded: [...nets].filter(([, k]) => k === 'added').map(([id]) => id),
    networksUpdated: [...nets].filter(([, k]) => k === 'updated').map(([id]) => id).filter((id) => !state.drafts.get(id)?.net.renamedFrom),
    networksRenamed: [...state.renames].map(([from, to]) => `${from} → ${to}`),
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
    countryEdits: [...state.countryEdits],
    deletedNetworks: [...state.deletedNetworks],
    renames: [...state.renames],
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
  state.countryEdits = new Map(snapshot.countryEdits ?? []);
  state.deletedNetworks = new Set(snapshot.deletedNetworks);
  state.renames = new Map(snapshot.renames ?? []);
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
