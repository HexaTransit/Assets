// Countries: country.json, flag, outline (shape.svg). The outline generator is a
// port of .github/scripts/generate_country_shape.py (Natural Earth 1:50m, public domain).

export const NE_SOURCE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson';
const SIZE = 1000;
const TOLERANCE = 1.2; // in viewBox units

export const CODE_RE = /^[a-z]{2}$/;

/** Natural Earth feature of a country: by ISO alpha-3 when given, else by ISO alpha-2 (ISO_A2_EH fixes France, Norway…). */
export function findCountryFeature(data, code, a3 = '') {
  const A3 = a3.trim().toUpperCase();
  const A2 = code.trim().toUpperCase();
  return data.features.find((f) => (A3 ? f.properties.ADM0_A3 === A3
    : f.properties.ISO_A2_EH === A2 || f.properties.ISO_A2 === A2)) || null;
}

function polygonsOf(feature) {
  const g = feature.geometry;
  return g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
}

function inBbox(ring, bbox) {
  if (!bbox) return true;
  const lon = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const lat = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  return bbox[0] <= lon && lon <= bbox[2] && bbox[1] <= lat && lat <= bbox[3];
}

function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const dist = (p, a, b) => {
    if (a[0] === b[0] && a[1] === b[1]) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    return Math.abs((b[1] - a[1]) * p[0] - (b[0] - a[0]) * p[1] + b[0] * a[1] - b[1] * a[0]) / Math.hypot(b[0] - a[0], b[1] - a[1]);
  };
  const keep = new Array(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let best = 0;
    let index = null;
    for (let k = i + 1; k < j; k++) {
      const d = dist(points[k], points[i], points[j]);
      if (d > best) { best = d; index = k; }
    }
    if (index !== null && best > tolerance) { keep[index] = true; stack.push([i, index], [index, j]); }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * The outline of a country as the SVG used by the app (one <path> of M/L/Z commands,
 * viewBox whose longest side is 1000). `bbox` = [lonMin, latMin, lonMax, latMax] keeps
 * only the land inside (e.g. metropolitan France without its overseas territories).
 */
export function generateShape(feature, bbox = null) {
  const rings = polygonsOf(feature).map((poly) => poly[0]).filter((r) => inBbox(r, bbox));
  if (!rings.length) throw new Error('no land in the requested area');
  const lats = rings.flatMap((r) => r.map((p) => p[1]));
  const k = Math.cos(((Math.min(...lats) + Math.max(...lats)) / 2) * Math.PI / 180);
  const proj = rings.map((r) => r.map(([lon, lat]) => [lon * k, -lat]));
  const xs = proj.flatMap((r) => r.map((p) => p[0]));
  const ys = proj.flatMap((r) => r.map((p) => p[1]));
  const minX = Math.min(...xs); const maxX = Math.max(...xs);
  const minY = Math.min(...ys); const maxY = Math.max(...ys);
  const scale = SIZE / Math.max(maxX - minX, maxY - minY);
  const width = Math.round((maxX - minX) * scale);
  const height = Math.round((maxY - minY) * scale);
  const parts = [];
  let points = 0;
  for (const ring of proj) {
    const scaled = ring.map(([x, y]) => [(x - minX) * scale, (y - minY) * scale]);
    const simple = simplify(scaled, TOLERANCE);
    if (simple.length < 4) continue; // tiny islands at this scale
    parts.push(`M${simple.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`);
    points += simple.length;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">\n`
    + '  <!-- Natural Earth 1:50m (public domain) -->\n'
    + `  <path d="${parts.join('')}"/>\n`
    + '</svg>\n';
  return { svg, contours: parts.length, points, width, height };
}

/** Same rule as check_layout.py. */
export function validateShapeSvg(text) {
  if (!/viewBox="[-\d.\s,]+"/.test(text) || !/<path[^>]*\sd="/.test(text)) return 'the outline must have a viewBox and a <path d="…">';
  if (/<script|on\w+\s*=/i.test(text)) return 'the outline must not contain scripts';
  return null;
}

export function countryJson({ code, names }) {
  return `${JSON.stringify({ code, flag: code.toUpperCase(), name: names }, null, 2)}\n`;
}

/** Errors of the names of a country ({en: 'Germany', fr: 'Allemagne'}). */
export function validateNames(names) {
  const errors = [];
  if (!names?.en?.trim()) errors.push('name: the English name is required');
  for (const [lang, n] of Object.entries(names || {})) {
    if (!/^[a-z]{2}$/.test(lang)) errors.push(`name: "${lang}" is not a two-letter language code`);
    else if (!n.trim()) errors.push(`name: the ${lang} name is empty`);
  }
  return errors;
}

/** Errors of a country to create. `flagValid` tells whether the flag image is a PNG. */
export function validateCountry({ code, names, flagValid, shape }, existingCodes) {
  const errors = [];
  if (!CODE_RE.test(code || '')) errors.push('code: two lowercase letters (ISO 3166-1, e.g. "de")');
  else if (existingCodes.has(code)) errors.push(`code: "${code}" already exists`);
  errors.push(...validateNames(names));
  if (!flagValid) errors.push('flag: a PNG image is required (official proportions)');
  if (!shape) errors.push('outline: generate it from Natural Earth or upload an SVG');
  else { const e = validateShapeSvg(shape); if (e) errors.push(`outline: ${e}`); }
  return errors;
}
