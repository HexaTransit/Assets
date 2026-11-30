import { CONFIG } from '../config.js';
import { h, append, clear, debounce } from './dom.js';
import { GitHub, finishLogin, getToken, isConfigured, setToken, startLogin } from './github.js';
import { brandMark, icon } from './icons.js';
import {
  state, subscribe, indexRepository, collectProblems, computeChanges, closeNetwork, openNetwork, listNetworks,
  snapshotState, restoreState, staleFiles,
} from './state.js';
import { clearDraft, loadDraft, saveDraft } from './persist.js';
import { parseHash, route, setRoute } from './route.js';
import { renderBrowseTab } from './tab-browse.js';
import { renderLinesTab } from './tab-lines.js';
import { renderRulesTab } from './tab-rules.js';
import { renderAlertsTab } from './tab-alerts.js';
import { renderShapesTab } from './tab-shapes.js';
import { renderReviewTab } from './tab-review.js';

const app = document.getElementById('app');
const TABS = [
  ['browse', 'Browse', 'folder', false],
  ['lines', 'Lines', 'list', true],
  ['rules', 'Rules', 'rules', true],
  ['alerts', 'Alerts', 'alert', true],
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
    state.baseCommit = await gh.baseCommit().catch(() => null);
    state.baseShas = new Map(gh.shas);
    await Promise.all(Object.keys(state.countries).map(async (cc) => {
      try {
        const text = await gh.readText(`logo/${cc}/country.json`);
        const info = JSON.parse(text);
        Object.assign(state.countries[cc], { name: info.name?.en || cc, info, text });
      } catch { /* the code is shown instead */ }
    }));
  } catch (e) {
    if (e.status === 401) { setToken(null); loginScreen('Your session expired. Please log in again.'); return; }
    screen(h('p', { class: 'err' }, `Cannot load the repository: ${e.message}`));
    return;
  }
  const key = `${state.user.login}@${CONFIG.repo}`;
  workspace(gh, { key, saved: await loadDraft(key) });
}

function workspace(gh, { key, saved }) {
  let current = 'browse';
  let autosave = !saved; // never overwrite a saved draft before the visitor chose what to do with it
  function persist() {
    if (!autosave) return;
    if (computeChanges().length === 0) clearDraft(key); else saveDraft(key, snapshotState());
  }
  const notices = h('div');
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
    onSubmitted: () => { persist(); draw(); },
    // no autosave while leaving (it would write the work back), and wait for the draft to be deleted before reloading
    startOver: async () => { autosave = false; await clearDraft(key); history.replaceState(null, '', location.pathname); location.reload(); },
  };

  const show = () => {
    draw();
    setRoute({ network: state.net?.id ?? null, tab: current });
    const render = { browse: renderBrowseTab, lines: renderLinesTab, rules: renderRulesTab, alerts: renderAlertsTab, shapes: renderShapesTab, review: renderReviewTab }[current];
    render(panel, ctx);
  };

  screen(notices, tabBar, context, panel, bar);
  subscribe(debounce(draw, 200));

  // ---- Draft kept in this browser ----
  subscribe(debounce(persist, 1200));
  window.addEventListener('pagehide', persist);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persist(); });

  if (saved && saved.version === 1 && (saved.drafts.length || saved.newCountries.length || saved.deletedNetworks.length || saved.deletedCountries.length)) {
    const ago = Math.max(1, Math.round((Date.now() - saved.savedAt) / 60000));
    const when = ago < 90 ? `${ago} min ago` : ago < 2880 ? `${Math.round(ago / 60)} h ago` : `${Math.round(ago / 1440)} days ago`;
    const banner = h('section', { class: 'card banner' },
      h('p', {}, h('strong', {}, saved.pr ? `Work saved in this browser, already sent as pull request #${saved.pr.number}` : 'Unsent work was saved in this browser'), ` (${when}): ${saved.drafts.length} network(s) opened, ${saved.uploads.length} image(s), `
        + `${saved.newCountries.length + saved.deletedCountries.length + saved.deletedNetworks.length} country / deletion change(s).`),
      h('div', { class: 'row-inline' },
        h('button', {
          type: 'button', class: 'primary',
          onclick: () => {
            if (!restoreState(saved)) { clearDraft(key); banner.remove(); autosave = true; return; }
            autosave = true;
            banner.remove();
            const stale = staleFiles(gh.shas);
            if (stale.length) {
              notices.append(h('section', { class: 'card warn' }, h('h3', {}, icon('alert', 16), ' Some files changed since this draft'),
                h('p', {}, `${stale.length} file(s) of your pull request changed on the ${CONFIG.baseBranch} branch since you edited them. `
                  + 'Sending is blocked for them (they would be overwritten): redo those edits on the current version, or discard that part.'),
                h('ul', {}, stale.slice(0, 8).map((p) => h('li', {}, h('code', {}, p))))));
            }
            current = state.net ? 'lines' : 'browse';
            show();
          },
        }, icon('undo', 16), 'Restore it'),
        h('button', { type: 'button', onclick: () => { clearDraft(key); autosave = true; banner.remove(); } }, 'Discard')));
    notices.append(banner);
  }

  // ---- Link to a network, a tab or a line ----
  (async () => {
    const wanted = parseHash(location.hash);
    if (wanted && !saved) {
      const [cc, ...rest] = wanted.network.split('-');
      const net = listNetworks(cc).find((n) => n.id === wanted.network && !n.deleted && !n.isNew);
      if (net) {
        try { await openNetwork(gh, net.country, net.folder); route.pendingLine = wanted.line; current = wanted.tab || 'lines'; } catch { /* the Browse tab is shown */ }
      }
      void rest;
    }
    show();
  })();

  window.addEventListener('beforeunload', (e) => {
    if (computeChanges().length) { e.preventDefault(); e.returnValue = ''; }
  });
}

main();
