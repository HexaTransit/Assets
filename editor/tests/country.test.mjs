import test from 'node:test';
import assert from 'node:assert/strict';

import { findCountryFeature, generateShape, validateShapeSvg, countryJson, validateCountry } from '../src/country.js';

const square = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]];
const data = {
  features: [
    { properties: { ADM0_A3: 'FRA', ISO_A2: '-99', ISO_A2_EH: 'FR' }, geometry: { type: 'MultiPolygon', coordinates: [[square(0, 40, 8)], [square(60, -20, 2)]] } },
    { properties: { ADM0_A3: 'BEL', ISO_A2: 'BE', ISO_A2_EH: 'BE' }, geometry: { type: 'Polygon', coordinates: [square(3, 49, 3)] } },
  ],
};

test('find a country by ISO alpha-2 (even when ISO_A2 is -99) or by alpha-3', () => {
  assert.equal(findCountryFeature(data, 'fr').properties.ADM0_A3, 'FRA');
  assert.equal(findCountryFeature(data, 'be').properties.ADM0_A3, 'BEL');
  assert.equal(findCountryFeature(data, 'xx', 'bel').properties.ADM0_A3, 'BEL');
  assert.equal(findCountryFeature(data, 'zz'), null);
});

test('outline: longest side is 1000, one path of M/L/Z, bbox drops overseas land', () => {
  const fr = findCountryFeature(data, 'fr');
  const all = generateShape(fr);
  assert.equal(all.contours, 2);
  const main = generateShape(fr, [-6, 35, 12, 52]);
  assert.equal(main.contours, 1);
  assert.equal(Math.max(main.width, main.height), 1000);
  assert.match(main.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+">\n/);
  assert.match(main.svg, /<path d="M[\d. L]+Z"\/>/);
  assert.equal(validateShapeSvg(main.svg), null);
  assert.throws(() => generateShape(fr, [100, 0, 110, 10]), /no land/);
});

test('outline: dense coastlines are simplified', () => {
  const ring = Array.from({ length: 2000 }, (_, i) => {
    const a = (i / 2000) * 2 * Math.PI;
    return [Math.cos(a) * 5 + 10, Math.sin(a) * 5 + 45];
  });
  ring.push(ring[0]);
  const out = generateShape({ geometry: { type: 'Polygon', coordinates: [ring] } });
  assert.ok(out.points < 400, `${out.points} points`);
});

test('outline svg check', () => {
  assert.ok(validateShapeSvg('<svg></svg>'));
  assert.ok(validateShapeSvg('<svg viewBox="0 0 1 1"><script>x</script><path d="M0 0"/></svg>'));
  assert.equal(validateShapeSvg('<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>'), null);
});

test('country.json is written like the existing ones', () => {
  assert.equal(countryJson({ code: 'de', names: { fr: 'Allemagne', en: 'Germany' } }),
    '{\n  "code": "de",\n  "flag": "DE",\n  "name": {\n    "fr": "Allemagne",\n    "en": "Germany"\n  }\n}\n');
});

test('country validation', () => {
  const ok = { code: 'it', names: { en: 'Italy' }, flagValid: true, shape: '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>' };
  assert.deepEqual(validateCountry(ok, new Set(['fr'])), []);
  const e = validateCountry({ code: 'ITA', names: { fr: '', xx1: 'a' }, flagValid: false, shape: null }, new Set()).join('\n');
  for (const part of ['two lowercase letters', 'English name is required', 'fr name is empty', 'not a two-letter', 'flag', 'outline']) {
    assert.ok(e.includes(part), `missing: ${part}\n${e}`);
  }
  assert.ok(validateCountry({ ...ok, code: 'fr' }, new Set(['fr']))[0].includes('already exists'));
});
