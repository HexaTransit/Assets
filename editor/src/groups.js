// Line groups of trafic.json (`lines`): what the service alerts screen of the app lists. A group is an array whose
// first item is its header ({transportLogo, title?, logo?}) and the next ones are lines
// ({lineId, lineName, lineLogo, lineLogoDark?, isDisabled?, companyId?}). Mirrors .github/models/trafic.schema.json
// and check_logo_path_existence.py; the CI stays the reference.

import { MODE_FOLDERS, logoRepoPath } from './validate.js';

export const GROUP_MODES = ['metro', 'tram', 'bus', 'train', 'rer', 'ferry', 'cable'];

export const transportLogoOf = (mode) => `assets/icons/transportMode/${mode}_white.png`;
export const modeOf = (logo) => /transportMode\/([a-z]+)_white\.png$/.exec(logo || '')?.[1] ?? null;

export const isHeader = (item) => item && typeof item === 'object' && 'transportLogo' in item && !('lineName' in item);

export const newGroup = (mode = 'bus') => [{ transportLogo: transportLogoOf(mode) }];
export const newLine = (props = {}) => ({ lineId: '', lineName: '', lineLogo: '', ...props });

/** lineId -> lineName of every line of the groups that has an id. */
export function lineIdsOf(groups) {
  const ids = new Map();
  for (const group of groups || []) {
    for (const item of group) if (item && !isHeader(item) && item.lineId) ids.set(String(item.lineId), item.lineName || '');
  }
  return ids;
}

/** Group of a mode (`metro`, `bus`…), created at the end when there is none. */
export function groupFor(groups, mode) {
  let group = groups.find((g) => modeOf(g[0]?.transportLogo) === mode);
  if (!group) { group = newGroup(mode); groups.push(group); }
  return group;
}

/** Adds the lines of lines_picto.csv that are not in the groups yet; returns how many were added. */
export function addMissingLines(groups, rows) {
  const known = lineIdsOf(groups);
  let added = 0;
  for (const row of rows) {
    const [, lineId, lineName, logoPath, type] = row.fields.map((f) => f.trim());
    if (!lineId || known.has(lineId)) continue;
    const mode = GROUP_MODES.includes(MODE_FOLDERS[type]) ? MODE_FOLDERS[type] : 'bus';
    groupFor(groups, mode).push(newLine({ lineId, lineName, lineLogo: logoPath }));
    known.set(lineId, lineName);
    added++;
  }
  return added;
}

const HEX = /^[0-9a-fA-F]{3,8}$/;

/**
 * Errors and warnings of the groups. Items that are identical to the ones of `base` (the file as it is in the
 * repository) are not checked: legacy data never blocks an unrelated contribution.
 */
export function validateGroups(groups, base, networkDir, hasFile) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(groups)) return { errors: ['lines must be a list of groups'], warnings };
  const known = new Set((base || []).flat().map((i) => JSON.stringify(i)));
  const logoOk = (where, value) => {
    const path = logoRepoPath(value, networkDir);
    if (path && !hasFile(path)) errors.push(`${where}: logo not found (${path})`);
  };
  const seen = new Map();
  groups.forEach((group, g) => {
    const gw = `group ${g + 1}`;
    if (!Array.isArray(group) || group.length === 0) { errors.push(`${gw}: a group needs at least its header`); return; }
    group.forEach((item, i) => {
      const unchanged = known.has(JSON.stringify(item));
      if (i === 0) {
        if (!isHeader(item) || typeof item.transportLogo !== 'string' || !item.transportLogo) { errors.push(`${gw}: the first item must be the header with a transportLogo`); return; }
      } else if (isHeader(item)) { errors.push(`${gw}: only the first item can be a header`); return; }
      if (!unchanged || i !== 0) { /* checked below */ }
      if (unchanged) { if (i > 0 && item.lineId) seen.set(String(item.lineId), (seen.get(String(item.lineId)) || 0) + 1); return; }
      const where = i === 0 ? `${gw} (header)` : `${gw}, line ${i}${item.lineName ? ` (${item.lineName})` : ''}`;
      if (i === 0) {
        if ('title' in item) {
          const t = item.title;
          const okTitle = (typeof t === 'string' && t.trim()) || (t && typeof t === 'object' && typeof t.en === 'string' && t.en.trim()
            && Object.entries(t).every(([k, v]) => /^[a-z]{2}$/.test(k) && typeof v === 'string' && v.trim()));
          if (!okTitle) errors.push(`${where}: the title is a text, or texts per language with at least "en"`);
        }
        if ('logo' in item) { if (typeof item.logo !== 'string' || !item.logo) errors.push(`${where}: logo path expected`); else logoOk(where, item.logo); }
        return;
      }
      if (typeof item.lineName !== 'string' || !item.lineName.trim()) errors.push(`${where}: lineName is required`);
      if ('lineId' in item && typeof item.lineId !== 'string') errors.push(`${where}: lineId must be a text`);
      const logo = item.lineLogo;
      if (typeof logo === 'string' && logo) logoOk(where, logo);
      else if (logo && typeof logo === 'object') {
        if (typeof logo.textDisplay !== 'string' || !HEX.test(logo.color || '') || !HEX.test(logo.textColor || '')) {
          errors.push(`${where}: a colour badge needs a text and two colours (hexadecimal, without #)`);
        }
      } else errors.push(`${where}: a logo is required (an image, or a colour badge)`);
      if (item.lineLogoDark != null) { if (typeof item.lineLogoDark !== 'string' || !item.lineLogoDark) errors.push(`${where}: dark logo path expected`); else logoOk(where, item.lineLogoDark); }
      if ('isDisabled' in item && typeof item.isDisabled !== 'boolean') errors.push(`${where}: isDisabled must be true or false`);
      if (item.lineId) seen.set(String(item.lineId), (seen.get(String(item.lineId)) || 0) + 1);
    });
  });
  for (const [id, n] of seen) if (n > 1) warnings.push(`lineId "${id}" appears ${n} times in the alerts groups`);
  return { errors, warnings };
}
