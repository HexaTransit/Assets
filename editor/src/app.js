import { CONFIG } from '../config.js';
import { h, append, clear, debounce } from './dom.js';
import { GitHub, finishLogin, getToken, isConfigured, setToken, startLogin } from './github.js';
import { state, subscribe, indexRepository, collectProblems, computeChanges } from './state.js';
import { renderNetworkTab } from './tab-network.js';
import { renderLinesTab } from './tab-lines.js';
import { renderRulesTab } from './tab-rules.js';
import { renderShapesTab } from './tab-shapes.js';
import { renderReviewTab } from './tab-review.js';

const app = document.getElementById('app');
const TABS = [
  ['network', 'Network'],
  ['lines', 'Lines'],
  ['rules', 'Rules'],
  ['shapes', 'Shapes'],
  ['review', 'Review & submit'],
];

function screen(...children) {
  clear(app);
  append(app, h('header', { class: 'top' }, h('h1', {}, 'HexaTransit Assets editor'), headerRight()), ...children);
}

function headerRight() {
  if (!state.user) return h('span');
  return h('span', { class: 'user' }, `${state.user.login} `,
    h('button', { type: 'button', class: 'small', onclick: () => { setToken(null); location.reload(); } }, 'Log out'));
}

function intro() {
  return h('section', { class: 'card' },
    h('p', {}, 'Add or fix line logos, network feeds and feed rules of the ',
      h('a', { href: `https://github.com/${CONFIG.repo}`, target: '_blank', rel: 'noopener' }, CONFIG.repo),
      ' repository without using Git. Your changes are sent as a pull request from your own GitHub account; ',
      'automatic checks then verify them against the app.'));
}

function loginScreen(error) {
  screen(
    intro(),
    error ? h('p', { class: 'err' }, error) : null,
    isConfigured()
      ? h('button', { type: 'button', class: 'primary', onclick: startLogin }, 'Log in with GitHub')
      : h('p', { class: 'err' }, 'The editor is not configured yet: set clientId and tokenUrl in editor/config.js (see editor/README.md).'),
    h('p', { class: 'hint' }, 'The editor asks for the "public_repo" permission, only to fork the repository and open a pull request. ',
      'The token stays in this browser tab.'),
  );
}

async function main() {
  let error = null;
  try { await finishLogin(); } catch (e) { error = e.message; }
  const token = getToken();
  if (!token || !isConfigured()) { loginScreen(error); return; }

  screen(h('p', { class: 'hint' }, 'Loading the repository…'));
  const gh = new GitHub(token);
  try {
    state.token = token;
    state.user = await gh.user();
    indexRepository(await gh.listFiles());
    await Promise.all(Object.keys(state.countries).map(async (cc) => {
      try {
        const info = JSON.parse(await gh.readText(`logo/${cc}/country.json`));
        state.countries[cc].name = info.name?.en || cc;
      } catch { /* the code is shown instead */ }
    }));
  } catch (e) {
    if (e.status === 401) { setToken(null); loginScreen('Your session expired. Please log in again.'); return; }
    screen(h('p', { class: 'err' }, `Cannot load the repository: ${e.message}`));
    return;
  }
  workspace(gh);
}

function workspace(gh) {
  let current = 'network';
  const panel = h('main', { class: 'panel' });
  const tabBar = h('nav', { class: 'tabs', role: 'tablist' });

  const draw = () => {
    const { errors } = collectProblems();
    clear(tabBar);
    TABS.forEach(([id, label]) => tabBar.append(h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(id === current), class: id === current ? 'tab active' : 'tab',
      disabled: id !== 'network' && !state.net,
      onclick: () => { current = id; show(); },
    }, label, id === 'review' && errors.length ? h('span', { class: 'count' }, String(errors.length)) : null)));
  };

  const ctx = {
    gh,
    setBusy: (busy) => panel.classList.toggle('busy', busy),
    onOpened: () => { current = state.csv.rows.length || !state.net.isNew ? 'lines' : 'network'; show(); },
  };

  const show = () => {
    draw();
    const render = { network: renderNetworkTab, lines: renderLinesTab, rules: renderRulesTab, shapes: renderShapesTab, review: renderReviewTab }[current];
    render(panel, ctx);
  };

  screen(intro(), tabBar, panel);
  subscribe(debounce(draw, 200));
  show();

  window.addEventListener('beforeunload', (e) => {
    if (computeChanges().length) { e.preventDefault(); e.returnValue = ''; }
  });
}

main();
