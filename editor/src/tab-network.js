import { h, clear } from './dom.js';
import { state, openNetwork, createNetwork, notify } from './state.js';
import { listFeeds } from './transitous.js';
import { FOLDER_RE, safeFileName } from './validate.js';
import { logoField } from './widgets.js';

export function renderNetworkTab(root, { gh, onOpened, setBusy }) {
  clear(root);
  const picker = h('div');
  root.append(
    h('h2', {}, 'Choose a network'),
    h('p', { class: 'hint' }, 'Edit an existing network, or create a new one in an existing country. ' +
      'To add a country (flag and outline), open a pull request as described in the README.'),
    picker,
  );
  if (state.net) root.append(networkDetails(root, { gh, onOpened, setBusy }));
  renderPicker(picker, root, { gh, onOpened, setBusy });
}

function renderPicker(picker, root, ctx) {
  const countries = Object.keys(state.countries);
  let country = state.net?.country || countries[0];
  const list = h('div', { class: 'chips' });
  const countrySel = h('select', { 'aria-label': 'Country' },
    countries.map((c) => h('option', { value: c }, c.toUpperCase())));
  countrySel.value = country;

  const draw = () => {
    clear(list);
    country = countrySel.value;
    state.networks.filter((n) => n.country === country).forEach((n) => list.append(
      h('button', {
        type: 'button', class: state.net?.id === n.id && !state.net.isNew ? 'chip active' : 'chip',
        onclick: async () => {
          ctx.setBusy(true);
          try { await openNetwork(ctx.gh, n.country, n.folder); } catch (e) { alert(e.message); }
          ctx.setBusy(false);
          renderNetworkTab(root, ctx);
          ctx.onOpened();
        },
      }, n.folder)));
  };
  countrySel.addEventListener('change', draw);
  draw();

  const folder = h('input', { type: 'text', placeholder: 'new-network (lowercase, digits, dashes)', 'aria-label': 'New network folder' });
  const create = h('button', {
    type: 'button',
    onclick: () => {
      const name = folder.value.trim();
      if (!FOLDER_RE.test(name)) { alert('Use lowercase letters, digits and dashes, e.g. "star".'); return; }
      if (state.networks.some((n) => n.id === `${countrySel.value}-${name}`)) { alert('This network already exists: pick it in the list.'); return; }
      createNetwork(countrySel.value, name);
      renderNetworkTab(root, ctx);
      ctx.onOpened();
    },
  }, 'Create network');

  picker.append(
    h('div', { class: 'row' }, h('label', {}, 'Country ', countrySel)),
    list,
    h('div', { class: 'row' }, folder, create),
  );
}

function networkDetails(root, { gh }) {
  const box = h('section', { class: 'card' });
  const net = state.net;
  box.append(h('h3', {}, net.isNew ? `New network ${net.id}` : `Network ${net.id}`));

  // Transitous feeds
  const feedList = h('ul', { class: 'plain' });
  const drawFeeds = () => {
    clear(feedList);
    state.feeds.forEach((f, i) => feedList.append(h('li', {},
      h('code', {}, f), ' ',
      h('button', { type: 'button', class: 'small', onclick: () => { state.feeds.splice(i, 1); drawFeeds(); notify(); } }, 'Remove'))));
    if (!state.feeds.length) feedList.append(h('li', { class: 'hint' }, 'No feed yet: the app needs at least one.'));
  };
  const datalist = h('datalist', { id: 'feed-options' });
  const feedInput = h('input', { type: 'text', list: 'feed-options', placeholder: 'fr-reseau-urbain-STAR', class: 'wide', 'aria-label': 'Transitous feed' });
  listFeeds(net.country).then((feeds) => feeds.forEach((f) => datalist.append(h('option', { value: f }))));
  const addFeed = () => {
    const v = feedInput.value.trim();
    if (!v) return;
    if (!v.startsWith(`${net.country}-`)) { alert(`A feed id starts with the country code: "${net.country}-…".`); return; }
    if (!state.feeds.includes(v)) state.feeds.push(v);
    feedInput.value = '';
    drawFeeds();
    notify();
  };
  drawFeeds();
  box.append(
    h('h4', {}, 'Transitous feeds'),
    h('p', { class: 'hint' }, 'Feed id = country code + the source name in the ',
      h('a', { href: `https://github.com/public-transport/transitous/blob/main/feeds/${net.country}.json`, target: '_blank', rel: 'noopener' }, 'Transitous feed list'), '.'),
    feedList, datalist,
    h('div', { class: 'row' }, feedInput, h('button', { type: 'button', onclick: addFeed }, 'Add feed')),
  );

  if (net.isNew) box.append(traficSection());
  return box;
}

function traficSection() {
  const enabled = h('input', { type: 'checkbox', checked: Boolean(state.trafic) });
  const fields = h('div', { class: 'grid2', hidden: !state.trafic });
  const bind = (key) => (e) => { state.trafic[key] = e.target.value.trim(); notify(); };
  const draw = () => {
    clear(fields);
    if (!state.trafic) return;
    fields.append(
      h('label', {}, 'Network name', h('input', { type: 'text', value: state.trafic.companyName, oninput: bind('companyName') })),
      h('label', {}, 'Main city', h('input', { type: 'text', value: state.trafic.city, oninput: bind('city') })),
      h('label', {}, 'GTFS-RT alerts URL (optional)', h('input', { type: 'url', value: state.trafic.gtfsRTUrl, oninput: bind('gtfsRTUrl') })),
      h('label', {}, 'Network logo', logoField({
        value: state.trafic.companyLogo,
        onChange: (v) => { state.trafic.companyLogo = v; notify(); },
        suggest: (ext) => `${safeFileName(state.net.folder)}.${ext}`,
      })),
    );
  };
  enabled.addEventListener('change', () => {
    state.trafic = enabled.checked ? { companyName: '', city: '', companyLogo: '', gtfsRTUrl: '' } : null;
    fields.hidden = !state.trafic;
    draw();
    notify();
  });
  draw();
  return h('div', {},
    h('h4', {}, 'Service alerts page (optional)'),
    h('label', {}, enabled, ' Also list this network in the service alerts screen (creates trafic.json without lines)'),
    fields);
}
