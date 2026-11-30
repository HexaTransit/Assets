// Header of trafic.json (network name, city, logo, alerts URL, shapes): read and patched
// without touching the rest of the file, with its own indentation, so that a pull request
// shows only the lines that changed.

export const HEADER_KEYS = ['companyName', 'city', 'companyLogo', 'gtfsRTUrl'];
const ORDER = ['companyId', 'companyName', 'city', 'companyLogo', 'gtfsRTUrl', 'shapes', 'lines'];

const normalize = (text) => text.replace(/^﻿/, '').replace(/\r\n/g, '\n');

function pickEntry(data, companyId) {
  const entries = Array.isArray(data) ? data : [data];
  if (entries.length === 1) return entries[0];
  return entries.find((e) => e && e.companyId === companyId) || null;
}

/** Current header values of the network (empty string when absent), or null if the entry is not found. */
export function readHeader(text, companyId) {
  const entry = pickEntry(JSON.parse(normalize(text)), companyId);
  if (!entry) return null;
  const out = {};
  for (const k of [...HEADER_KEYS, 'shapes']) out[k] = typeof entry[k] === 'string' ? entry[k] : '';
  return out;
}

function insertKey(entry, key, value) {
  const index = ORDER.indexOf(key);
  const rebuilt = {};
  let done = false;
  for (const [k, v] of Object.entries(entry)) {
    if (!done && ORDER.indexOf(k) > index) { rebuilt[key] = value; done = true; }
    rebuilt[k] = v;
  }
  if (!done) rebuilt[key] = value;
  for (const k of Object.keys(entry)) delete entry[k];
  Object.assign(entry, rebuilt);
}

/**
 * Applies `updates` ({key: string}; an empty string removes the key) to the entry of the
 * network. Returns {text, changed, reformatted} or {error}.
 */
export function patchTrafic(text, updates, companyId) {
  const clean = normalize(text);
  const data = JSON.parse(clean);
  const entry = pickEntry(data, companyId);
  if (!entry) return { error: 'trafic.json lists several networks and none is this one: edit it by hand' };

  const m = clean.match(/^\n?([ \t]+)"/m) || clean.match(/\n([ \t]+)\S/);
  const indent = m ? (m[1].includes('\t') ? '\t' : m[1].length) : 2;
  const end = clean.endsWith('\n') ? '\n' : '';
  const reformatted = JSON.stringify(JSON.parse(clean), null, indent) + end !== clean;

  let changed = false;
  for (const [key, value] of Object.entries(updates)) {
    const has = key in entry;
    if (!value) { if (has) { delete entry[key]; changed = true; } }
    else if (!has) { insertKey(entry, key, value); changed = true; }
    else if (JSON.stringify(entry[key]) !== JSON.stringify(value)) { entry[key] = value; changed = true; }
  }
  if (!changed) return { text: clean, changed: false, reformatted };
  return { text: JSON.stringify(data, null, indent) + end, changed: true, reformatted };
}

/** The groups of lines (`lines`) of the network, or null when the entry is not found. */
export function readLines(text, companyId) {
  const entry = pickEntry(JSON.parse(normalize(text)), companyId);
  return entry ? (Array.isArray(entry.lines) ? entry.lines : []) : null;
}
