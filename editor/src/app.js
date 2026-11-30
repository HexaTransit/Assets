import { CONFIG } from '../config.js';
import { h, append, clear, debounce } from './dom.js';
import { GitHub, finishLogin, getToken, isConfigured, setToken, startLogin } from './github.js';
import { brandMark, icon } from './icons.js';
import { state, subscribe, indexRepository, collectProblems, computeChanges, closeNetwork } from './state.js';
import { renderBrowseTab } from './tab-browse.js';
import { renderLinesTab } from './tab-lines.js';
import { renderRulesTab } from './tab-rules.js';
import { renderShapesTab } from './tab-shapes.js';
import { renderReviewTab } from './tab-review.js';

const app = document.getElementById('app');
const TABS = [
  ['browse', 'Browse', 'folder', false],
  ['lines', 'Lines', 'list', true],
  ['rules', 'Rules', 'rules', true],
  ['shapes', 'Shapes', 'map', true],
  ['review', 'Review & submit', 'pr', false],
];

function topbar() {
  return h('header', { class: 'topbar' },
    h('div', { class: 'brand' }, brandMark(32), h('div', {}, h('h1', {}, 'Assets editor'), h('small', {}, 'HexaTransit data, without Git'))),
    state.user
      ? h('div', { class: 'user' },
        state.user.avatar_url ? h('img', { class: 'avatar', src: state.user.avatar_url, alt: '' }) : null,
        state.user.login,
        h('button', { type: 'button', class: 'small', onclick: () => { setToken(null); location.reload(); } }, 'Log out'))
      : null);
}

function screen(...children) {
  clear(app);
  append(app, topbar(), ...children);
}

function intro() {
  return h('section', { class: 'card hero' },
    h('h2', { style: 'margin-top:0' }, 'Improve the data of the HexaTransit app'),
    h('p', {}, 'Add or fix line logos, network feeds, feed rules, line paths, networks and countries of the ',
      h('a', { href: `https://github.com/${CONFIG.repo}`, target: '_blank', rel: 'noopener' }, CONFIG.repo),
      ' repository, without using Git. Your changes are sent as a pull request from your own GitHub account, ',
      'then checked automatically against the app.'));
}

function loginScreen(error) {
  screen(
    intro(),
    error ? h('p', { class: 'err' }, error) : null,
    isConfigured()
      ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: startLogin }, icon('arrow', 16), 'Log in with GitHub'))
      : h('p', { class: 'err' }, 'The editor is not configured yet: set clientId and tokenUrl in editor/config.js (see editor/README.md).'),
    h('p', { class: 'hint' }, 'The editor asks for the "public_repo" permission, only to fork the repository and open a pull request. ',
      'The token stays in this browser tab.'),
  );
}

async function main() {
  window.dispatchEvent(new Event('assets-editor-started'));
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
  let current = 'browse';
  const panel = h('main', { class: 'panel' });
  const tabBar = h('nav', { class: 'tabs', role: 'tablist' });
  const context = h('div', { class: 'context' });
  const bar = h('div', { class: 'actionbar' });

  const draw = () => {
    const { errors } = collectProblems();
    const changes = computeChanges();

    clear(tabBar);
    TABS.forEach(([id, label, ic, needsNetwork]) => tabBar.append(h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(id === current), class: 'tab',
      disabled: needsNetwork && !state.net,
      onclick: () => { current = id; show(); },
    }, icon(ic, 16), label, id === 'review' && errors.length ? h('span', { class: 'count' }, String(errors.length)) : null)));

    clear(context);
    if (state.net) {
      append(context, 'Editing ', h('strong', {}, state.net.id), state.net.isNew ? h('span', { class: 'pill new' }, 'new') : null,
        h('button', { type: 'button', class: 'small ghost', onclick: () => { closeNetwork(); current = 'browse'; show(); } }, icon('x', 14), 'Close'));
    }

    clear(bar);
    bar.append(h('div', { class: 'inner' },
      h('div', { class: 'status' },
        changes.length ? h('span', {}, h('strong', {}, String(changes.length)), ` file${changes.length === 1 ? '' : 's'} in your pull request`) : 'No change yet',
        errors.length ? h('span', { class: 'pill gone' }, `${errors.length} issue${errors.length === 1 ? '' : 's'} to fix`) : null),
      current === 'review' ? null
        : h('button', { type: 'button', class: 'primary', disabled: !changes.length, onclick: () => { current = 'review'; show(); } }, icon('pr', 16), 'Review & submit')));
  };

  const ctx = {
    gh,
    setBusy: (busy) => panel.classList.toggle('busy', busy),
    onOpened: () => { current = 'lines'; show(); },
  };

  const show = () => {
    draw();
    const render = { browse: renderBrowseTab, lines: renderLinesTab, rules: renderRulesTab, shapes: renderShapesTab, review: renderReviewTab }[current];
    render(panel, ctx);
  };

  screen(tabBar, context, panel, bar);
  subscribe(debounce(draw, 200));
  show();

  window.addEventListener('beforeunload', (e) => {
    if (computeChanges().length) { e.preventDefault(); e.returnValue = ''; }
  });
}

main();
