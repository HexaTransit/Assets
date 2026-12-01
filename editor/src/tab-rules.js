import { h, clear } from './dom.js';
import { state, notify } from './state.js';
import { MARKER_ICONS, MODES } from './validate.js';
import { logoField, modeSelect, modeChecklist, regexField, defaultLogoName } from './widgets.js';

let sample = ''; // text used to try the patterns

export function renderRulesTab(root) {
  clear(root);
  if (!state.net) { root.append(h('p', { class: 'hint' }, 'Choose a network first.')); return; }
  const rules = state.rules;
  const refreshers = [];
  const sampleInput = h('input', {
    type: 'text', value: sample, class: 'wide', placeholder: 'TGV INOUI 6201',
    'aria-label': 'Trip name to try',
    oninput: (e) => { sample = e.target.value; refreshers.forEach((r) => r.refresh()); },
  });
  const rx = (opts) => { const f = regexField({ ...opts, getSample: () => sample }); refreshers.push(f); return f; };
  const touch = () => notify();

  const section = (title, help, body) => h('section', { class: 'card' }, h('h3', {}, title), h('p', { class: 'hint' }, help), body);

  // A list editor: `fields(item, redraw)` builds the inputs of one item.
  const listEditor = (key, blank, fields) => {
    const box = h('div');
    const draw = () => {
      clear(box);
      (rules[key] ||= []).forEach((item, i) => box.append(h('div', { class: 'rule' },
        h('div', { class: 'rule-fields' }, fields(item, i)),
        h('div', { class: 'rule-actions' },
          h('button', { type: 'button', class: 'small', disabled: i === 0, 'aria-label': 'Move up', onclick: () => { [rules[key][i - 1], rules[key][i]] = [rules[key][i], rules[key][i - 1]]; draw(); touch(); } }, '↑'),
          h('button', { type: 'button', class: 'small', disabled: i === rules[key].length - 1, 'aria-label': 'Move down', onclick: () => { [rules[key][i + 1], rules[key][i]] = [rules[key][i], rules[key][i + 1]]; draw(); touch(); } }, '↓'),
          h('button', { type: 'button', class: 'small danger', onclick: () => { rules[key].splice(i, 1); draw(); touch(); } }, 'Delete'))
      )));
      box.append(h('button', { type: 'button', onclick: () => { rules[key].push(blank()); draw(); touch(); } }, 'Add'));
    };
    draw();
    return box;
  };

  const set = (item, key) => (e) => { item[key] = e.target.value; touch(); };
  const setModes = (item, key) => (modes) => { if (modes.length) item[key] = modes; else delete item[key]; touch(); };

  const modeFixes = listEditor('modeFixes', () => ({ match: '', mode: 'HIGHSPEED_RAIL' }), (it) => [
    h('label', {}, 'Trip name matches', rx({ value: it.match, onChange: (v) => { it.match = v; touch(); } })),
    h('label', {}, 'Set mode to', modeSelect(it.mode, (v) => { it.mode = v; touch(); })),
    h('label', {}, 'Only if the feed says', modeChecklist(it.fromModes, setModes(it, 'fromModes'))),
  ]);

  const brands = listEditor('brands', () => ({ match: '', name: '' }), (it) => [
    h('label', {}, 'Trip name matches', rx({ value: it.match, onChange: (v) => { it.match = v; touch(); } })),
    h('label', {}, 'Brand name', h('input', { type: 'text', value: it.name, oninput: set(it, 'name') })),
    h('label', {}, 'Logo (optional)', logoField({
      value: it.logo,
      onChange: (v) => { if (v) it.logo = v; else delete it.logo; touch(); },
      suggest: (ext) => defaultLogoName('brands', it.name, ext),
    })),
    h('label', {}, 'Only for modes', modeChecklist(it.modes, setModes(it, 'modes'))),
  ]);

  const modeLogosBox = h('div');
  const drawModeLogos = () => {
    clear(modeLogosBox);
    Object.entries(rules.modeLogos ||= {}).forEach(([mode, logo]) => modeLogosBox.append(h('div', { class: 'rule' },
      h('div', { class: 'rule-fields' },
        h('label', {}, 'Mode', modeSelect(mode, (m) => {
          if (m === mode || m in rules.modeLogos) return;
          const next = {};
          for (const [k, v] of Object.entries(rules.modeLogos)) next[k === mode ? m : k] = v;
          rules.modeLogos = next; drawModeLogos(); touch();
        })),
        h('label', {}, 'Logo', logoField({
          value: logo,
          onChange: (v) => { rules.modeLogos[mode] = v; touch(); },
          suggest: (ext) => defaultLogoName('brands', mode.toLowerCase(), ext),
        }))),
      h('div', { class: 'rule-actions' }, h('button', { type: 'button', class: 'small danger', onclick: () => { delete rules.modeLogos[mode]; drawModeLogos(); touch(); } }, 'Delete')))));
    modeLogosBox.append(h('button', {
      type: 'button',
      onclick: () => {
        const free = MODES.find((m) => !(m in rules.modeLogos));
        if (free) { rules.modeLogos[free] = ''; drawModeLogos(); touch(); }
      },
    }, 'Add'));
  };
  drawModeLogos();

  const mission = rx({ value: rules.missionCode, caseInsensitive: false, placeholder: '^[A-Z][A-Z0-9]{3}$',
    onChange: (v) => { if (v) rules.missionCode = v; else delete rules.missionCode; touch(); } });

  const copied = h('input', {
    type: 'text', class: 'wide', value: (rules.copiedLines || []).join(', '), placeholder: 'TER, Intercités',
    oninput: (e) => { rules.copiedLines = e.target.value.split(',').map((s) => s.trim()).filter(Boolean); touch(); },
  });

  const categories = h('input', {
    type: 'text', class: 'wide', value: (rules.trainCategories || []).join(', '), placeholder: 'ICE, RJX',
    oninput: (e) => {
      const list = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
      if (list.length) rules.trainCategories = list; else delete rules.trainCategories;
      touch();
    },
  });

  const markers = listEditor('markerIcons', () => ({ lines: '', icon: 'bus' }), (it) => [
    h('label', {}, 'Line name matches', rx({ value: it.lines, onChange: (v) => { it.lines = v; touch(); } })),
    h('label', {}, 'Name of these lines (optional)', h('input', {
      type: 'text', value: it.name || '', placeholder: 'RER', 'aria-label': 'Name of these lines',
      title: 'What the network calls this kind of line: shown before the line name (“RER B”) instead of the generic mode',
      oninput: (e) => { const v = e.target.value.trim(); if (v) it.name = v; else delete it.name; touch(); },
    })),
    h('label', {}, 'Map icon', (() => {
      const s = h('select', { 'aria-label': 'Icon' }, MARKER_ICONS.map((i) => h('option', { value: i }, i)));
      s.value = it.icon; s.addEventListener('change', () => { it.icon = s.value; touch(); }); return s;
    })()),
    h('label', {}, 'Only for modes', modeChecklist(it.modes, setModes(it, 'modes'))),
  ]);

  root.append(
    h('h2', {}, `Rules of ${state.net.id}`),
    h('p', { class: 'hint' }, 'The app knows no network: what is specific to a feed lives here, in rules.json. Every section is optional: leave it empty if the feed needs nothing. Patterns are regular expressions (case-insensitive), tried against the trip name, e.g. “^OUIGO\b” matches “OUIGO 7801”. ',
      h('a', { href: 'https://github.com/HexaTransit/Assets#network-rules', target: '_blank', rel: 'noopener' }, 'Reference')),
    h('label', { class: 'card sample' }, 'Try a trip name against every pattern: ', sampleInput),
    section('Mode fixes', 'The feed publishes the wrong mode (e.g. a TGV published as a regional train): give the trip name and the right mode. “Only if the feed says” restricts the fix to trips published with those modes; empty = any mode.', modeFixes),
    section('Brands', 'Commercial brands sharing one route (TGV INOUI, OUIGO…) become their own line, with their own pill and filter in the app. The first match wins: put the most specific first (use ↑ ↓). Without a logo, the brand name is shown as a pill. “Only for modes” limits the brand to those modes; empty = all.', brands),
    section('Logos by mode', 'Fallback logo of the routes that match no brand (e.g. the routes of a station), one per mode.', modeLogosBox),
    section('Mission code', 'Pattern of the mission codes some feeds publish as destination (RER-like, e.g. “NORA”): the app shows them as a code next to the real destination. Case-sensitive, unlike the other patterns. Leave empty if the feed has none.', mission),
    section('Train categories', 'Categories of long-distance trains published as “<category> <number>” (comma-separated, 1 to 5 letters, e.g. ICE, RJX): “RE 123” is then a train number, not a line. Completes the list shared by all feeds (rules_global.json): only add what is missing there.', categories),
    section('Copied lines', 'Line names under which this feed republishes trains that another feed already provides (comma-separated, e.g. TER): the app hides these copies when the original train is shown.', copied),
    section('Marker icons', 'Map marker icon of a stop served by some lines (pattern on the line name, optional modes), and optionally what the network calls them (“RER”): the app then shows “RER B” instead of the generic mode.', markers),
  );
}
