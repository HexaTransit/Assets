import { h, clear } from './dom.js';
import { state, notify } from './state.js';
import { MARKER_ICONS, MODES } from './validate.js';
import { logoField, modeSelect, modeChecklist, regexField, defaultLogoName } from './widgets.js';

let sample = ''; // text used to try the patterns
const collapsed = new Set(); // sections closed by the visitor (kept across redraws)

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
  const sections = []; // { count(), badge, nav, navCount }
  const updateCounts = () => sections.forEach((x) => {
    const n = x.count();
    for (const el of [x.badge, x.nav]) el.classList.toggle('zero', n === 0);
    x.badge.textContent = String(n);
    x.navCount.textContent = String(n);
  });
  const touch = () => { updateCounts(); notify(); };

  // A collapsible card: title, number of entries, explanation, body.
  const section = (id, title, help, count, body) => {
    const badge = h('span', { class: 'rules-count', title: 'Entries in this section' });
    const details = h('details', { class: 'card rules-section', id: `rules-${id}`, open: !collapsed.has(id) },
      h('summary', {}, h('h3', {}, title), badge),
      h('p', { class: 'hint' }, help),
      body);
    details.addEventListener('toggle', () => { if (details.open) collapsed.delete(id); else collapsed.add(id); });
    const navCount = h('span', { class: 'rules-count' });
    const nav = h('button', {
      type: 'button', class: 'chip-nav',
      onclick: () => { details.open = true; details.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
    }, title, navCount);
    sections.push({ count, badge, nav, navCount });
    return details;
  };

  // A list editor: `fields(item, i)` builds the inputs of one item.
  const listEditor = (key, blank, fields, { addLabel = 'Add a rule', empty = 'Nothing yet.' } = {}) => {
    const box = h('div');
    const swap = (i, j) => { const l = rules[key]; [l[i], l[j]] = [l[j], l[i]]; draw(); touch(); };
    const draw = () => {
      clear(box);
      const list = (rules[key] ||= []);
      if (!list.length) box.append(h('p', { class: 'rules-empty' }, empty));
      list.forEach((item, i) => box.append(h('div', { class: 'rule' },
        h('span', { class: 'rule-num', title: 'Position (the first match wins where the order matters)' }, String(i + 1)),
        h('div', { class: 'rule-fields' }, fields(item, i)),
        h('div', { class: 'rule-actions' },
          h('button', { type: 'button', class: 'small', disabled: i === 0, title: 'Move up', 'aria-label': 'Move up', onclick: () => swap(i, i - 1) }, '↑'),
          h('button', { type: 'button', class: 'small', disabled: i === list.length - 1, title: 'Move down', 'aria-label': 'Move down', onclick: () => swap(i, i + 1) }, '↓'),
          h('button', { type: 'button', class: 'small danger', title: 'Delete this rule', onclick: () => { list.splice(i, 1); draw(); touch(); } }, 'Delete')))));
      box.append(h('button', { type: 'button', class: 'rules-add', onclick: () => { list.push(blank()); draw(); touch(); } }, `+ ${addLabel}`));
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
  ], { addLabel: 'Add a mode fix', empty: 'No mode fix: the modes of the feed are kept as they are.' });

  const brands = listEditor('brands', () => ({ match: '', name: '' }), (it) => [
    h('label', {}, 'Trip name matches', rx({ value: it.match, onChange: (v) => { it.match = v; touch(); } })),
    h('label', {}, 'Brand name', h('input', { type: 'text', value: it.name, oninput: set(it, 'name') })),
    h('label', {}, 'Logo (optional)', logoField({
      value: it.logo,
      onChange: (v) => { if (v) it.logo = v; else delete it.logo; touch(); },
      suggest: (ext) => defaultLogoName('brands', it.name, ext),
    })),
    h('label', {}, 'Only for modes', modeChecklist(it.modes, setModes(it, 'modes'))),
  ], { addLabel: 'Add a brand', empty: 'No brand: every route is one line, named after the feed.' });

  const modeLogosBox = h('div');
  const drawModeLogos = () => {
    clear(modeLogosBox);
    const entries = Object.entries(rules.modeLogos ||= {});
    if (!entries.length) modeLogosBox.append(h('p', { class: 'rules-empty' }, 'No fallback logo.'));
    entries.forEach(([mode, logo], i) => modeLogosBox.append(h('div', { class: 'rule' },
      h('span', { class: 'rule-num' }, String(i + 1)),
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
    const full = MODES.every((m) => m in rules.modeLogos);
    modeLogosBox.append(h('button', {
      type: 'button', class: 'rules-add', disabled: full, title: full ? 'Every mode already has a logo' : '',
      onclick: () => {
        const free = MODES.find((m) => !(m in rules.modeLogos));
        if (free) { rules.modeLogos[free] = ''; drawModeLogos(); touch(); }
      },
    }, '+ Add a logo'));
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
  ], { addLabel: 'Add a marker icon', empty: 'No marker icon: the app picks the icon from the mode.' });

  const badges = listEditor('serviceBadges', () => ({ match: '', color: '757575' }), (it) => [
    h('label', {}, 'Service type matches', rx({ value: it.match, onChange: (v) => { it.match = v; touch(); } })),
    h('label', {}, 'Colour (hex)', h('input', {
      type: 'text', value: it.color || '', placeholder: 'D32F2F', 'aria-label': 'Colour',
      oninput: (e) => { it.color = e.target.value.trim(); touch(); },
    })),
    h('label', {}, 'Text colour (optional)', h('input', {
      type: 'text', value: it.textColor || '', placeholder: 'FFFFFF', 'aria-label': 'Text colour',
      oninput: (e) => { const v = e.target.value.trim(); if (v) it.textColor = v; else delete it.textColor; touch(); },
    })),
  ], { addLabel: 'Add a service badge', empty: 'No service badge: the service type is shown as a neutral outlined badge.' });

  const operators = listEditor('operators', () => ({ match: '', name: '', logo: '' }), (it) => [
    h('label', {}, 'Route id matches', rx({ value: it.match, placeholder: '^Tokyu\\.', onChange: (v) => { it.match = v; touch(); } })),
    h('label', {}, 'Operator name', h('input', { type: 'text', value: it.name, oninput: set(it, 'name') })),
    h('label', {}, 'Logo', logoField({
      value: it.logo,
      onChange: (v) => { it.logo = v || ''; touch(); },
      suggest: (ext) => defaultLogoName('operators', it.name, ext),
    })),
  ], { addLabel: 'Add an operator', empty: 'No operator logo.' });

  const count = (key) => () => (rules[key] || []).length;
  const secs = [
    section('modeFixes', 'Mode fixes', 'The feed publishes the wrong mode (e.g. a TGV published as a regional train): give the trip name and the right mode. “Only if the feed says” restricts the fix to trips published with those modes; empty = any mode.', count('modeFixes'), modeFixes),
    section('brands', 'Brands', 'Commercial brands sharing one route (TGV INOUI, OUIGO…) become their own line, with their own pill and filter in the app. The first match wins: put the most specific first (use ↑ ↓). Without a logo, the brand name is shown as a pill. “Only for modes” limits the brand to those modes; empty = all.', count('brands'), brands),
    section('operators', 'Operators', 'Logo of the company running some lines, shown next to the line. The pattern is tried against the route_id of the GTFS (without the feed), e.g. “^Tokyu\\.”. The first match wins.', count('operators'), operators),
    section('modeLogos', 'Logos by mode', 'Fallback logo of the routes that match no brand (e.g. the routes of a station), one per mode.', () => Object.keys(rules.modeLogos || {}).length, modeLogosBox),
    section('markerIcons', 'Marker icons', 'Map marker icon of a stop served by some lines (pattern on the line name, optional modes), and optionally what the network calls them (“RER”): the app then shows “RER B” instead of the generic mode.', count('markerIcons'), markers),
    section('serviceBadges', 'Service badges', 'Coloured badge of the service type some feeds put in front of the destination, e.g. “(快速 Rapid) 青梅” (the text between the parentheses). The first match wins: put the most specific first (use ↑ ↓), e.g. “Rapid Express” before “Express”.', count('serviceBadges'), badges),
    section('missionCode', 'Mission code', 'Pattern of the mission codes some feeds publish as destination (RER-like, e.g. “NORA”): the app shows them as a code next to the real destination. Case-sensitive, unlike the other patterns. Leave empty if the feed has none.', () => (rules.missionCode ? 1 : 0), mission),
    section('trainCategories', 'Train categories', 'Categories of long-distance trains published as “<category> <number>” (comma-separated, 1 to 5 letters, e.g. ICE, RJX): “RE 123” is then a train number, not a line. Completes the list shared by all feeds (rules_global.json): only add what is missing there.', count('trainCategories'), categories),
    section('copiedLines', 'Copied lines', 'Line names under which this feed republishes trains that another feed already provides (comma-separated, e.g. TER): the app hides these copies when the original train is shown.', count('copiedLines'), copied),
  ];
  updateCounts();

  root.append(
    h('h2', {}, `Rules of ${state.net.id}`),
    h('p', { class: 'hint' }, 'The app knows no network: what is specific to a feed lives here, in rules.json. Every section is optional: leave it empty if the feed needs nothing. Patterns are regular expressions (case-insensitive), tried against the trip name, e.g. “^OUIGO\\b” matches “OUIGO 7801”. ',
      h('a', { href: 'https://github.com/HexaTransit/Assets#network-rules', target: '_blank', rel: 'noopener' }, 'Reference')),
    h('div', { class: 'rules-sticky' },
      h('label', { class: 'card sample' }, 'Try a trip name against every pattern: ', sampleInput),
      h('nav', { class: 'rules-nav', 'aria-label': 'Sections' }, sections.map((x) => x.nav))),
    ...secs,
  );
}
