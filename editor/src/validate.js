// Checks mirrored from .github/scripts (check_rules.py, check_layout.py,
// check_logo_path_existence.py). The CI stays the reference: these checks only
// give contributors an immediate answer.

export const MODES = [
  'TRAM', 'SUBWAY', 'FERRY', 'AIRPLANE', 'BUS', 'COACH', 'RAIL',
  'HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL', 'REGIONAL_FAST_RAIL',
  'REGIONAL_RAIL', 'SUBURBAN', 'FUNICULAR', 'AERIAL_LIFT', 'OTHER', 'METRO',
  'CABLE_CAR',
];
export const MARKER_ICONS = ['bus', 'tram', 'metro', 'rer', 'train', 'ferry', 'cable'];
export const RULE_FIELDS = ['modeFixes', 'brands', 'modeLogos', 'missionCode', 'copiedLines', 'markerIcons', 'trainCategories', 'serviceBadges', 'operators'];

export const FOLDER_RE = /^[a-z0-9][a-z0-9-]*$/;
export const IMAGE_PATH_RE = /^([A-Za-z0-9][A-Za-z0-9_-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|webp)$/;

/** Full repository path of a logo given in a network file, or null when not in the repo. */
export function logoRepoPath(value, networkDir) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  if (v.startsWith('https://hexatransit.fr/assets/')) return v.slice('https://hexatransit.fr/assets/'.length);
  if (v.includes('://') || v.startsWith('assets/')) return null;
  if (v.startsWith('/')) return v.slice(1);
  return `${networkDir}/${v}`;
}

export function compileRegex(value, caseInsensitive = true) {
  if (typeof value !== 'string' || !value) return { error: 'regular expression expected' };
  try {
    return { regex: new RegExp(value, caseInsensitive ? 'i' : '') };
  } catch (e) {
    return { error: `invalid regular expression (${e.message})` };
  }
}

function checkModes(errors, where, value) {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value) || !value.every((m) => typeof m === 'string')) {
    errors.push(`${where}: list of modes expected`);
    return;
  }
  for (const m of value) if (!MODES.includes(m)) errors.push(`${where}: unknown mode "${m}"`);
}

function checkLogo(errors, where, value, networkDir, hasFile) {
  if (typeof value !== 'string' || !value) { errors.push(`${where}: logo path expected`); return; }
  const path = logoRepoPath(value, networkDir);
  if (path && !hasFile(path)) errors.push(`${where}: logo not found (${path})`);
}

/** Mirror of check_file() in check_rules.py. */
export function validateRules(rules, networkDir, hasFile) {
  const errors = [];
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return ['rules: object expected'];
  for (const key of Object.keys(rules)) {
    if (!RULE_FIELDS.includes(key)) errors.push(`rules: unknown field "${key}"`);
  }
  (rules.modeFixes || []).forEach((fix, i) => {
    const w = `modeFixes[${i}]`;
    const r = compileRegex(fix.match);
    if (r.error) errors.push(`${w}.match: ${r.error}`);
    checkModes(errors, `${w}.mode`, [fix.mode]);
    checkModes(errors, `${w}.fromModes`, fix.fromModes);
  });
  const names = new Set();
  (rules.brands || []).forEach((brand, i) => {
    const w = `brands[${i}]`;
    const r = compileRegex(brand.match);
    if (r.error) errors.push(`${w}.match: ${r.error}`);
    if (typeof brand.name !== 'string' || !brand.name.trim()) errors.push(`${w}.name: brand name expected`);
    else if (names.has(brand.name)) errors.push(`${w}.name: "${brand.name}" already used`);
    names.add(brand.name);
    checkModes(errors, `${w}.modes`, brand.modes);
    if ('logo' in brand) checkLogo(errors, `${w}.logo`, brand.logo, networkDir, hasFile);
  });
  (rules.operators || []).forEach((o, i) => {
    const w = `operators[${i}]`;
    const r = compileRegex(o.match);
    if (r.error) errors.push(`${w}.match: ${r.error}`);
    if (typeof o.name !== 'string' || !o.name.trim()) errors.push(`${w}.name: operator name expected`);
    checkLogo(errors, `${w}.logo`, o.logo, networkDir, hasFile);
  });
  const modeLogos = rules.modeLogos || {};
  if (typeof modeLogos !== 'object' || Array.isArray(modeLogos)) errors.push('modeLogos: must map a mode to a logo');
  else {
    for (const [mode, logo] of Object.entries(modeLogos)) {
      checkModes(errors, 'modeLogos', [mode]);
      checkLogo(errors, `modeLogos.${mode}`, logo, networkDir, hasFile);
    }
  }
  if ('missionCode' in rules) {
    const r = compileRegex(rules.missionCode, false);
    if (r.error) errors.push(`missionCode: ${r.error}`);
  }
  const copied = rules.copiedLines || [];
  if (!Array.isArray(copied) || !copied.every((c) => typeof c === 'string' && c)) {
    errors.push('copiedLines: list of line names expected');
  }
  if (rules.trainCategories !== undefined
      && !(Array.isArray(rules.trainCategories) && rules.trainCategories.every((c) => /^[A-Za-z]{1,5}$/.test(c)))) {
    errors.push('trainCategories: list of train categories expected (1 to 5 letters, e.g. "ICE")');
  }
  (rules.serviceBadges || []).forEach((b, i) => {
    const w = `serviceBadges[${i}]`;
    const r = compileRegex(b.match);
    if (r.error) errors.push(`${w}.match: ${r.error}`);
    if (typeof b.color !== 'string' || !/^#?[0-9A-Fa-f]{6}$/.test(b.color)) errors.push(`${w}.color: hex colour expected ("D32F2F")`);
    if (b.textColor !== undefined && !(typeof b.textColor === 'string' && /^#?[0-9A-Fa-f]{6}$/.test(b.textColor))) errors.push(`${w}.textColor: hex colour expected ("FFFFFF")`);
  });
  (rules.markerIcons || []).forEach((m, i) => {
    const w = `markerIcons[${i}]`;
    const r = compileRegex(m.lines);
    if (r.error) errors.push(`${w}.lines: ${r.error}`);
    checkModes(errors, `${w}.modes`, m.modes);
    if (m.name !== undefined && (typeof m.name !== 'string' || !m.name.trim())) errors.push(`${w}.name: name expected ("RER")`);
    if (!MARKER_ICONS.includes(m.icon)) errors.push(`${w}.icon: unknown icon "${m.icon}" (${MARKER_ICONS.join(', ')})`);
  });
  return errors;
}

/**
 * Checks the edited rows of lines_picto.csv. Rows left untouched are not
 * checked: legacy data must not block an unrelated contribution.
 */
export function validateRows(rows, networkId, networkDir, hasFile) {
  const errors = [];
  const seen = new Map();
  rows.forEach((row, i) => {
    const [agency, lineId, name, logo, type] = row.fields.map((f) => f.trim());
    const key = `${lineId}:${agency}`;
    if (!seen.has(key)) seen.set(key, i + 1);
    else if (row.raw === null) errors.push(`line ${i + 1}: line_id "${lineId}" already used on line ${seen.get(key)}`);
    if (row.raw !== null) return;
    const w = `line ${i + 1}${name ? ` (${name})` : ''}`;
    if (agency !== networkId) errors.push(`${w}: agency_id must be "${networkId}"`);
    if (!lineId) errors.push(`${w}: line_id is required (the route_id of the GTFS)`);
    if (!name) errors.push(`${w}: lineName is required`);
    if (/[;\r\n]/.test(lineId + name)) errors.push(`${w}: ";" and line breaks are not allowed`);
    if (!MODES.includes(type)) errors.push(`${w}: unknown type "${type}"`);
    if (!logo) errors.push(`${w}: a logo is required`);
    else {
      const path = logoRepoPath(logo, networkDir);
      if (path && !hasFile(path)) errors.push(`${w}: logo not found (${path})`);
      if (path && !logo.includes('://') && !IMAGE_PATH_RE.test(logo.replace(/^\//, ''))) {
        errors.push(`${w}: logo path must look like "metro/A.png" (png, jpg or webp)`);
      }
    }
    for (const flag of [row.fields[5].trim(), row.fields[6].trim()]) {
      if (flag !== '0' && flag !== '1') errors.push(`${w}: isPriority and darkMode must be 0 or 1`);
    }
  });
  return errors;
}

export function validateNetwork({ country, folder, feeds, isNew }, existingIds) {
  const errors = [];
  if (!/^[a-z]{2}$/.test(country || '')) errors.push('network: choose a country');
  if (!FOLDER_RE.test(folder || '')) errors.push('network: the folder name must use lowercase letters, digits and dashes (e.g. "star")');
  if (isNew && existingIds.has(`${country}-${folder}`)) errors.push(`network: "${country}-${folder}" already exists`);
  if (!Array.isArray(feeds) || feeds.length === 0) errors.push('network: declare at least one Transitous feed');
  return errors;
}

export function validateImage(bytes) {
  const b = bytes;
  if (b.length > 5 * 1024 * 1024) return { error: 'image larger than 5 MB' };
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: 'png' };
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg' };
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return { ext: 'webp' };
  return { error: 'not a PNG, JPEG or WebP image' };
}

export function safeFileName(name) {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+/, '').slice(0, 60);
}

export const MODE_FOLDERS = {
  SUBWAY: 'metro', METRO: 'metro', TRAM: 'tram', BUS: 'bus', COACH: 'bus', RAIL: 'train',
  HIGHSPEED_RAIL: 'train', LONG_DISTANCE: 'train', NIGHT_RAIL: 'train', REGIONAL_FAST_RAIL: 'train',
  REGIONAL_RAIL: 'train', SUBURBAN: 'train', FERRY: 'ferry', CABLE_CAR: 'cable', AERIAL_LIFT: 'cable',
  FUNICULAR: 'funicular', AIRPLANE: 'plane', OTHER: 'other',
};
