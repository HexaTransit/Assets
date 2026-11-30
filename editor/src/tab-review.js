import { h, append, clear } from './dom.js';
import { icon } from './icons.js';
import { state, collectProblems, computeChanges, summarize } from './state.js';

const list = (items) => items.join(', ');

/** Title and description of the pull request, from what the session does. */
export function describe(s, changes) {
  const parts = [];
  if (s.countriesAdded.length) parts.push(`add ${list(s.countriesAdded)}`);
  if (s.networksAdded.length) parts.push(`add ${list(s.networksAdded)}`);
  if (s.networksUpdated.length) parts.push(`update ${list(s.networksUpdated)}`);
  if (s.networksDeleted.length) parts.push(`remove ${list(s.networksDeleted)}`);
  if (s.countriesDeleted.length) parts.push(`remove ${list(s.countriesDeleted)}`);
  let title = parts.join(', ');
  title = title ? title[0].toUpperCase() + title.slice(1) : 'Update assets';
  if (title.length > 72) title = `Update assets (${changes.length} files)`;

  const group = (heading, items) => (items.length ? [`**${heading}:** ${list(items.map((i) => `\`${i}\``))}`] : []);
  const body = [
    `### ${title}`, '',
    ...group('Countries added', s.countriesAdded), ...group('Countries removed', s.countriesDeleted),
    ...group('Networks added', s.networksAdded), ...group('Networks updated', s.networksUpdated),
    ...group('Networks removed', s.networksDeleted), '',
    '<details><summary>Files</summary>', '',
    ...changes.slice(0, 200).map((c) => `- ${c.kind}: \`${c.path}\``),
    changes.length > 200 ? `- … and ${changes.length - 200} more` : '',
    '', '</details>', '',
    'Created with the [Assets editor](https://hexatransit.fr/assets/editor/).',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  return { title, body };
}

export function renderReviewTab(root, { gh, onSubmitted }) {
  clear(root);
  const { errors, warnings } = collectProblems();
  const changes = computeChanges();
  const summary = summarize(changes);
  const defaults = describe(summary, changes);

  const title = h('input', { type: 'text', value: defaults.title, class: 'wide', 'aria-label': 'Pull request title' });
  const body = h('textarea', { rows: 10, class: 'wide mono', 'aria-label': 'Pull request description' });
  body.value = defaults.body;
  const out = h('div', { class: 'result', role: 'status' });
  const send = h('button', { type: 'button', class: 'primary', disabled: errors.length > 0 || changes.length === 0 }, icon('pr', 16), 'Open the pull request');

  send.addEventListener('click', async () => {
    send.disabled = true;
    clear(out);
    const step = (t) => { out.textContent = t; };
    try {
      const slug = (summary.networksUpdated[0] || summary.networksAdded[0] || summary.networksDeleted[0] || summary.countriesAdded[0] || summary.countriesDeleted[0] || 'update');
      const pr = await gh.submit({
        login: state.user.login,
        branch: `editor/${slug}-${Date.now().toString(36)}`,
        title: title.value.trim() || defaults.title,
        body: body.value,
        message: title.value.trim() || defaults.title,
        changes,
        onStep: step,
        baseShas: state.baseShas,
      });
      onSubmitted?.();
      clear(out);
      out.append(h('p', { class: 'ok' }, icon('check', 16), ' Pull request opened: ', h('a', { href: pr.html_url, target: '_blank', rel: 'noopener' }, pr.html_url)),
        h('p', { class: 'hint' }, 'Automatic checks run on it; if one fails, a comment explains why. You can fix your work and edit the branch from GitHub.'));
    } catch (e) {
      clear(out);
      out.append(h('p', { class: 'err' }, `Could not open the pull request: ${e.message}`));
      send.disabled = false;
    }
  });

  if (!changes.length) {
    append(root, h('h2', {}, 'Review & submit'), h('div', { class: 'empty' }, 'Nothing to send yet. Pick a network in Browse, edit it, and come back here.'));
    return;
  }

  const counts = (kind) => changes.filter((c) => c.kind === kind).length;
  append(root,
    h('h2', {}, 'Review & submit'),
    h('p', { class: 'hint' }, 'Everything you did in this session goes into one pull request.'),
    problems('Fix these before submitting', errors, 'err', 'alert'),
    problems('Worth a look', warnings, 'warn', 'alert'),
    !errors.length ? h('p', { class: 'ok' }, icon('check', 16), ' No problem found by the editor. The repository checks (GTFS routes, layout…) run on the pull request.') : null,
    h('section', { class: 'card' },
      h('h3', {}, `${changes.length} file(s)`,
        ' ', counts('added') ? h('span', { class: 'tag added' }, `${counts('added')} added`) : null,
        ' ', counts('modified') ? h('span', { class: 'tag modified' }, `${counts('modified')} modified`) : null,
        ' ', counts('removed') ? h('span', { class: 'tag removed' }, `${counts('removed')} removed`) : null),
      h('ul', { class: 'plain' }, changes.slice(0, 300).map((c) => h('li', {}, h('span', { class: `tag ${c.kind}` }, c.kind), ' ', h('code', {}, c.path)))),
      changes.length > 300 ? h('p', { class: 'hint' }, `… and ${changes.length - 300} more.`) : null),
    h('section', { class: 'card' },
      h('h3', {}, 'Pull request'),
      h('label', {}, 'Title', title),
      h('label', {}, 'Description', body),
      h('p', { class: 'hint' }, `It will be opened from your fork (${state.user.login}) to HexaTransit/Assets. Only images you own or that are free to use belong in a pull request.`),
      h('div', { class: 'row' }, send), out),
  );
}

function problems(title, items, cls, ic) {
  if (!items.length) return null;
  return h('div', { class: `card ${cls}` }, h('h3', {}, icon(ic, 16), ` ${title}`), h('ul', {}, items.map((e) => h('li', {}, e))));
}
