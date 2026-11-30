import { h, append, clear } from './dom.js';
import { state, collectProblems, computeChanges } from './state.js';

export function renderReviewTab(root, { gh }) {
  clear(root);
  if (!state.net) { root.append(h('p', { class: 'hint' }, 'Choose a network first.')); return; }
  const { errors, warnings } = collectProblems();
  const changes = computeChanges();

  const defaultTitle = `${state.net.isNew ? 'Add' : 'Update'} ${state.net.id}`;
  const lines = state.csv.rows.filter((r) => r.raw === null).length;
  const defaultBody = [
    `### ${defaultTitle}`, '',
    ...changes.map((c) => `- ${c.kind}: \`${c.path}\``), '',
    lines ? `${lines} line(s) added or edited.` : '', '',
    'Created with the [Assets editor](https://hexatransit.fr/assets/editor/).',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');

  const title = h('input', { type: 'text', value: defaultTitle, class: 'wide', 'aria-label': 'Pull request title' });
  const body = h('textarea', { rows: 10, class: 'wide', 'aria-label': 'Pull request description' });
  body.value = defaultBody;
  const out = h('div', { class: 'result', role: 'status' });
  const send = h('button', { type: 'button', class: 'primary', disabled: errors.length > 0 || changes.length === 0 }, 'Open the pull request');

  send.addEventListener('click', async () => {
    send.disabled = true;
    clear(out);
    const step = (t) => { out.textContent = t; };
    try {
      const pr = await gh.submit({
        login: state.user.login,
        branch: `editor/${state.net.id}-${Date.now().toString(36)}`,
        title: title.value.trim() || defaultTitle,
        body: body.value,
        message: title.value.trim() || defaultTitle,
        changes,
        onStep: step,
      });
      clear(out);
      out.append(h('p', { class: 'ok' }, 'Pull request opened: ', h('a', { href: pr.html_url, target: '_blank', rel: 'noopener' }, pr.html_url)),
        h('p', { class: 'hint' }, 'Automatic checks run on it; if one fails, a comment explains why. You can fix your work and edit the branch from GitHub.'));
    } catch (e) {
      clear(out);
      out.append(h('p', { class: 'err' }, `Could not open the pull request: ${e.message}`));
      send.disabled = false;
    }
  });

  append(root,
    h('h2', {}, 'Review and submit'),
    problems('Fix these before submitting', errors, 'err'),
    problems('Worth a look', warnings, 'warn'),
    !errors.length ? h('p', { class: 'ok' }, 'No problem found by the editor. The repository checks (GTFS routes, layout…) run on the pull request.') : null,
    h('h3', {}, `${changes.length} file(s) will be sent`),
    changes.length
      ? h('ul', { class: 'plain' }, changes.map((c) => h('li', {}, h('span', { class: `tag ${c.kind}` }, c.kind), ' ', h('code', {}, c.path))))
      : h('p', { class: 'hint' }, 'Nothing changed yet.'),
    h('h3', {}, 'Pull request'),
    h('label', {}, 'Title', title),
    h('label', {}, 'Description', body),
    h('p', { class: 'hint' }, `It will be opened from your fork (${state.user.login}) to HexaTransit/Assets. Only images you own or that are free to use belong in a pull request.`),
    send, out,
  );
}

function problems(title, list, cls) {
  if (!list.length) return null;
  return h('div', { class: `card ${cls}` }, h('h3', {}, title), h('ul', {}, list.map((e) => h('li', {}, e))));
}
