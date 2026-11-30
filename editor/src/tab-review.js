import { CONFIG } from '../config.js';
import { h, append, clear } from './dom.js';
import { icon } from './icons.js';
import { state, collectProblems, computeChanges, summarize } from './state.js';

const list = (items) => items.join(', ');

/** Title and description of the pull request, from what the session does. */
export function describe(s, changes) {
  const parts = [];
  if (s.countriesAdded.length) parts.push(`add ${list(s.countriesAdded)}`);
  if (s.countriesEdited.length) parts.push(`update ${list(s.countriesEdited)}`);
  if (s.networksAdded.length) parts.push(`add ${list(s.networksAdded)}`);
  if (s.networksUpdated.length) parts.push(`update ${list(s.networksUpdated)}`);
  if (s.networksRenamed.length) parts.push(`rename ${list(s.networksRenamed)}`);
  if (s.networksDeleted.length) parts.push(`remove ${list(s.networksDeleted)}`);
  if (s.countriesDeleted.length) parts.push(`remove ${list(s.countriesDeleted)}`);
  let title = parts.join(', ');
  title = title ? title[0].toUpperCase() + title.slice(1) : 'Update assets';
  if (title.length > 72) title = `Update assets (${changes.length} files)`;

  const group = (heading, items) => (items.length ? [`**${heading}:** ${list(items.map((i) => `\`${i}\``))}`] : []);
  const body = [
    `### ${title}`, '',
    ...group('Countries added', s.countriesAdded), ...group('Countries updated', s.countriesEdited), ...group('Countries removed', s.countriesDeleted),
    ...group('Networks added', s.networksAdded), ...group('Networks updated', s.networksUpdated), ...group('Networks renamed', s.networksRenamed),
    ...group('Networks removed', s.networksDeleted), '',
    '<details><summary>Files</summary>', '',
    ...changes.slice(0, 200).map((c) => `- ${c.kind}: \`${c.path}\``),
    changes.length > 200 ? `- … and ${changes.length - 200} more` : '',
    '', '</details>', '',
    'Created with the [Assets editor](https://hexatransit.fr/assets/editor/).',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  return { title, body };
}

let notice = null; // one-time message shown after a send

export function renderReviewTab(root, ctx) {
  const { gh, onSubmitted } = ctx;
  clear(root);
  const { errors, warnings } = collectProblems();
  const changes = computeChanges();
  const summary = summarize(changes);
  const defaults = describe(summary, changes);
  const open = state.pr && state.pr.state !== 'merged' && state.pr.state !== 'closed' ? state.pr : null; // the pull request this work updates

  const title = h('input', { type: 'text', value: defaults.title, class: 'wide', 'aria-label': 'Pull request title' });
  const body = h('textarea', { rows: 10, class: 'wide mono', 'aria-label': 'Pull request description' });
  body.value = defaults.body;
  const out = h('div', { class: 'result', role: 'status' });
  const send = h('button', { type: 'button', class: 'primary', disabled: errors.length > 0 || changes.length === 0 },
    icon('pr', 16), open ? 'Update the pull request' : 'Open the pull request');

  send.addEventListener('click', async () => {
    send.disabled = true;
    clear(out);
    const step = (t) => { out.textContent = t; };
    try {
      const slug = (summary.networksUpdated[0] || summary.countriesEdited[0] || summary.networksAdded[0] || summary.networksDeleted[0] || summary.countriesAdded[0] || summary.countriesDeleted[0] || 'update');
      const branch = open ? open.branch : `editor/${slug}-${Date.now().toString(36)}`;
      const result = await gh.submit({
        login: state.user.login,
        branch,
        title: title.value.trim() || defaults.title,
        body: body.value,
        message: open ? `Update: ${title.value.trim() || defaults.title}` : title.value.trim() || defaults.title,
        changes,
        onStep: step,
        baseShas: state.baseShas,
        existing: open ? { number: open.number, headSha: open.headSha } : undefined,
      });
      state.pr = { number: result.number, url: result.html_url, branch, headSha: result.headSha, state: 'open' };
      notice = open ? 'The pull request was updated: the checks run again.' : 'Pull request opened: the checks are running.';
      onSubmitted?.();
      renderReviewTab(root, ctx);
    } catch (e) {
      clear(out);
      out.append(h('p', { class: 'err' }, `Could not ${open ? 'update' : 'open'} the pull request: ${e.message}`));
      send.disabled = false;
    }
  });

  if (!changes.length && !state.pr) {
    append(root, h('h2', {}, 'Review & submit'), h('div', { class: 'empty' }, 'Nothing to send yet. Pick a network in Browse, edit it, and come back here.'));
    return;
  }

  const counts = (kind) => changes.filter((c) => c.kind === kind).length;
  append(root,
    h('h2', {}, 'Review & submit'),
    state.pr ? prCard(gh, ctx, root) : h('p', { class: 'hint' }, 'Everything you did in this session goes into one pull request.'),
    problems('Fix these before submitting', errors, 'err', 'alert'),
    problems('Worth a look', warnings, 'warn', 'alert'),
    !errors.length && changes.length ? h('p', { class: 'ok' }, icon('check', 16), ' No problem found by the editor. The repository checks (GTFS routes, layout…) run on the pull request.') : null,
    changes.length ? h('section', { class: 'card' },
      h('h3', {}, `${changes.length} file(s)`,
        ' ', counts('added') ? h('span', { class: 'tag added' }, `${counts('added')} added`) : null,
        ' ', counts('modified') ? h('span', { class: 'tag modified' }, `${counts('modified')} modified`) : null,
        ' ', counts('removed') ? h('span', { class: 'tag removed' }, `${counts('removed')} removed`) : null),
      h('ul', { class: 'plain' }, changes.slice(0, 300).map((c) => h('li', {}, h('span', { class: `tag ${c.kind}` }, c.kind), ' ', h('code', {}, c.path)))),
      changes.length > 300 ? h('p', { class: 'hint' }, `… and ${changes.length - 300} more.`) : null) : null,
    changes.length ? h('section', { class: 'card' },
      h('h3', {}, open ? `Update pull request #${open.number}` : 'Pull request'),
      open
        ? h('p', { class: 'hint' }, 'Its branch is rebuilt from the current state of the repository and your work: the title and description stay as they are on GitHub.')
        : [h('label', {}, 'Title', title), h('label', {}, 'Description', body),
          h('p', { class: 'hint' }, `It will be opened from your fork (${state.user.login}) to ${CONFIG.repo}. Only images you own or that are free to use belong in a pull request.`)],
      h('div', { class: 'row' }, send), out) : null,
  );
}

const CHECK_ICON = { success: 'check', failure: 'alert', pending: 'clock', waiting: 'clock' };
const CHECK_TEXT = { success: 'passed', failure: 'failed', pending: 'running', waiting: 'waiting for a maintainer to approve it' };

/** State of the pull request opened from this work and of its checks; refreshed while the tab is shown. */
function prCard(gh, ctx, root) {
  const pr = state.pr;
  const box = h('section', { class: 'card pr-card' });
  const head = h('div', { class: 'le-head' });
  const list = h('ul', { class: 'plain checks' });
  const note = h('p', { class: 'hint', role: 'status' });
  const details = h('div');
  box.append(head, list, note, details);
  if (notice) { box.prepend(h('p', { class: 'ok' }, icon('check', 16), ` ${notice}`)); notice = null; }

  const render = (st) => {
    pr.state = st.state;
    clear(head); clear(list); clear(details);
    const pill = { open: ['pill new', 'open'], merged: ['pill edited', 'merged'], closed: ['pill gone', 'closed'] }[st.state] || ['pill', st.state];
    head.append(h('h3', {}, 'Pull request ', h('a', { href: st.url, target: '_blank', rel: 'noopener' }, `#${st.number}`), ' ', h('span', { class: pill[0] }, pill[1])),
      h('button', { type: 'button', class: 'small', onclick: refresh }, icon('undo', 14), 'Refresh'));
    for (const c of st.checks) {
      list.append(h('li', { class: `check ${c.state}` }, icon(CHECK_ICON[c.state] || 'clock', 16), ' ',
        c.url ? h('a', { href: c.url, target: '_blank', rel: 'noopener' }, c.name) : c.name, ' ',
        h('span', { class: 'hint' }, `${CHECK_TEXT[c.state] || c.state}${c.description ? ` · ${c.description}` : ''}`)));
    }
    if (!st.checks.length) list.append(h('li', { class: 'hint' }, 'No check reported yet.'));
    const failed = st.checks.some((c) => c.state === 'failure');
    const waiting = st.checks.some((c) => c.state === 'waiting');
    const running = st.checks.some((c) => c.state === 'pending');
    note.textContent = st.state === 'merged' ? 'This pull request was merged: your changes are now in the repository.'
      : st.state === 'closed' ? 'This pull request was closed.'
        : failed ? 'A check failed: fix the problem here, then press “Update the pull request”.'
          : waiting ? 'The checks of a first contribution wait for a maintainer to approve them.'
            : running ? 'The checks are running…' : st.checks.length ? 'All checks passed.' : '';
    if (failed && st.conformityComment) {
      details.append(h('details', { open: true }, h('summary', {}, 'Why it failed (comment of the checks)'), h('pre', { class: 'mono log' }, st.conformityComment)));
    }
    if (st.state === 'merged') {
      details.append(h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: () => ctx.startOver?.() }, 'Start over with the new version')));
    } else if (st.state === 'closed') {
      details.append(h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: () => { state.pr = null; ctx.onSubmitted?.(); renderReviewTab(root, ctx); } }, 'Open a new pull request')));
    } else {
      details.append(h('div', { class: 'row' }, h('button', { type: 'button', class: 'small ghost', onclick: () => { state.pr = null; ctx.onSubmitted?.(); renderReviewTab(root, ctx); } }, 'Open a separate pull request instead')));
    }
  };

  async function refresh() {
    try { render(await gh.prStatus(pr.number)); } catch (e) { note.textContent = `Cannot read the state of the pull request: ${e.message}`; }
  }
  head.append(h('h3', {}, `Pull request #${pr.number}`));
  refresh();
  const timer = setInterval(() => { if (!box.isConnected) clearInterval(timer); else refresh(); }, 20000);
  return box;
}

function problems(title, items, cls, ic) {
  if (!items.length) return null;
  return h('div', { class: `card ${cls}` }, h('h3', {}, icon(ic, 16), ` ${title}`), h('ul', {}, items.map((e) => h('li', {}, e))));
}
