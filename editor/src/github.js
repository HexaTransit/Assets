import { CONFIG } from '../config.js';

const API = 'https://api.github.com';
const TOKEN_KEY = 'assets-editor-token';
const STATE_KEY = 'assets-editor-oauth-state';
const HASH_KEY = 'assets-editor-oauth-hash';

export function getToken() {
  try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable: the user will log in again */ }
}

/** Address registered as the OAuth callback (the folder of the page, with a final slash). */
const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

export function isConfigured() {
  return Boolean(CONFIG.clientId && CONFIG.tokenUrl);
}

/** Sends the visitor to GitHub. `public_repo` is needed to fork and open a PR. */
export function startLogin() {
  const state = crypto.randomUUID();
  try { sessionStorage.setItem(STATE_KEY, state); sessionStorage.setItem(HASH_KEY, location.hash); } catch { /* checked on return */ }
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', CONFIG.clientId);
  url.searchParams.set('scope', 'public_repo');
  url.searchParams.set('state', state);
  url.searchParams.set('redirect_uri', redirectUri());
  location.assign(url);
}

/** Completes the login when GitHub sends the visitor back with ?code=. */
export async function finishLogin() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  if (!code) return null;
  const state = params.get('state');
  history.replaceState(null, '', redirectUri());
  let expected = null;
  try { expected = sessionStorage.getItem(STATE_KEY); sessionStorage.removeItem(STATE_KEY); } catch { /* */ }
  if (!expected || expected !== state) throw new Error('Login refused: unexpected state. Please try again.');
  const res = await fetch(CONFIG.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, redirect_uri: redirectUri() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(data.error || 'Login failed.');
  setToken(data.access_token);
  try { const hash = sessionStorage.getItem(HASH_KEY) || ''; sessionStorage.removeItem(HASH_KEY); history.replaceState(null, '', redirectUri() + hash); } catch { /* the link is only a convenience */ }
  return data.access_token;
}

export class GitHubError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export class GitHub {
  constructor(token) { this.token = token; this.shas = new Map(); }

  async api(path, { method = 'GET', body } = {}) {
    const res = await fetch(path.startsWith('http') ? path : API + path, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    this.scopes = res.headers?.get?.('x-oauth-scopes') ?? this.scopes;
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // Name the request: a bare "Not Found" does not say which of the many calls of a submission failed.
      const where = path.replace(API, '').split('?')[0];
      throw new GitHubError(`${data.message || `GitHub error ${res.status}`} (${method} ${where})`, res.status);
    }
    return data;
  }

  user() { return this.api('/user'); }

  /** Blob id of every file of the base branch (one call). */
  async fetchShas() {
    const data = await this.api(`/repos/${CONFIG.repo}/git/trees/${CONFIG.baseBranch}?recursive=1`);
    if (data.truncated) throw new GitHubError('The repository is too large to list; please report this.', 500);
    return new Map(data.tree.filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));
  }

  /** Paths of all files of the repository; remembers their blob ids to read them. */
  async listFiles() {
    this.shas = await this.fetchShas();
    return new Set(this.shas.keys());
  }

  /** Commit of the base branch. */
  async baseCommit() {
    return (await this.api(`/repos/${CONFIG.repo}/git/ref/heads/${CONFIG.baseBranch}`)).object.sha;
  }

  /**
   * Text file of the base branch, or null when it does not exist.
   *
   * Once the repository is listed, files are read by their blob id (git/blobs/<sha>): the address holds no
   * file name, so content blockers that match words such as "trafic" cannot break it, a file that is not
   * in the listing costs no request, and everything comes from the same commit. Before the listing, the
   * contents API is used. Both go through the API with the contributor's token (rate-limited per account,
   * not per IP address like raw.githubusercontent.com, whose throttling answers have no CORS headers).
   */
  async readText(path) {
    let url;
    if (this.shas.size) {
      const sha = this.shas.get(path);
      if (!sha) return null;
      url = `${API}/repos/${CONFIG.repo}/git/blobs/${sha}`;
    } else {
      const encoded = path.split('/').map(encodeURIComponent).join('/');
      url = `${API}/repos/${CONFIG.repo}/contents/${encoded}?ref=${encodeURIComponent(CONFIG.baseBranch)}`;
    }
    let res;
    try {
      res = await fetch(url, {
        headers: {
          Accept: 'application/vnd.github.raw+json',
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
    } catch (e) {
      throw new GitHubError(`Cannot read ${path}: ${e.message} (a browser extension or a network filter may be blocking api.github.com)`, 0);
    }
    if (res.status === 404) return null;
    if (res.status === 401) throw new GitHubError('Your session expired. Please log in again.', 401);
    if (!res.ok) throw new GitHubError(`Cannot read ${path} (${res.status})`, res.status);
    return res.text();
  }

  /**
   * Opens a pull request with `changes` ([{path, text?, bytes?, remove?}]) from
   * the contributor's fork. Reports progress through `onStep(message)`.
   */
  async submit({ login, branch, title, body, message, changes, onStep, baseShas, existing }) {
    const [owner, name] = CONFIG.repo.split('/');
    if (baseShas) {
      // Whole files are sent: a file that changed on the base branch since it was read would be overwritten.
      onStep('Checking that nobody changed these files meanwhile…');
      const fresh = await this.fetchShas();
      const stale = changes.map((c) => c.path).filter((p) => (baseShas.get(p) ?? null) !== (fresh.get(p) ?? null));
      if (stale.length) {
        const list = stale.slice(0, 5).join(', ') + (stale.length > 5 ? `… (${stale.length} files)` : '');
        throw new GitHubError(`These files changed on the ${CONFIG.baseBranch} branch since you read them: ${list}. `
          + 'Reload the editor and redo these edits (your draft is kept in this browser).', 409);
      }
    }
    onStep('Preparing your fork…');
    await this.api(`/repos/${CONFIG.repo}/forks`, { method: 'POST', body: {} }).catch((e) => {
      if (e.status !== 422) throw e; // 422: already forked
    });
    let fork = null;
    for (let i = 0; i < 30 && !fork; i++) {
      try { fork = await this.api(`/repos/${login}/${name}`); } catch (e) {
        if (e.status !== 404) throw e;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    if (!fork) throw new GitHubError('Your fork is not ready yet, please try again in a minute.', 504);
    const forkRepo = fork.full_name;
    // A repository of the same name that is not a fork of the base repository (GitHub then names the real fork
    // "Assets-1"), or one the token cannot write to, would only fail later with a bare "Not Found".
    if (fork.fork === false || (fork.parent && fork.parent.full_name !== CONFIG.repo)) {
      throw new GitHubError(`${forkRepo} exists but is not a fork of ${CONFIG.repo}. Rename or delete it on GitHub, then try again.`, 409);
    }
    if (fork.permissions && fork.permissions.push === false) {
      throw new GitHubError(`The editor cannot write to ${forkRepo}. Log out and log in again, and grant the access GitHub asks for.`, 403);
    }
    // The repository exists before its git data is copied: wait until the base branch can be read on the fork,
    // otherwise the first writes (blobs, trees, refs) answer "Not Found".
    let ready = false;
    for (let i = 0; i < 30 && !ready; i++) {
      try { await this.api(`/repos/${forkRepo}/git/ref/heads/${CONFIG.baseBranch}`); ready = true; } catch (e) {
        if (e.status !== 404 && e.status !== 409) throw e;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    if (!ready) throw new GitHubError('Your fork is still being created, please try again in a minute.', 504);
    // An older fork lags behind the base repository: the branch would start from a commit it does not have.
    // Best effort (already up to date, or diverged: the error of the next calls then tells what is wrong).
    onStep('Updating your fork…');
    await this.api(`/repos/${forkRepo}/merge-upstream`, { method: 'POST', body: { branch: CONFIG.baseBranch } }).catch(() => {});

    const upstream = await this.api(`/repos/${CONFIG.repo}/git/ref/heads/${CONFIG.baseBranch}`);
    const baseSha = upstream.object.sha;
    const baseCommit = await this.api(`/repos/${CONFIG.repo}/git/commits/${baseSha}`);
    if (existing) {
      // The branch is rebuilt from the base branch and the current work: commits that someone else added to it
      // (maintainers may edit it) would be lost, so refuse in that case.
      onStep('Updating the branch…');
      const head = await this.api(`/repos/${forkRepo}/git/ref/heads/${branch}`).catch((e) => {
        throw new GitHubError(`The branch of the pull request no longer exists (${e.message}). Open a new pull request.`, e.status);
      });
      if (existing.headSha && head.object.sha !== existing.headSha) {
        throw new GitHubError('The branch of the pull request has commits that were not made by this editor. '
          + 'Update it from GitHub, or open a new pull request.', 409);
      }
    } else {
      onStep('Creating a branch…');
      // A new fork can refuse its first write ("Not Found") for a few seconds after it can be read.
      for (let i = 0; ; i++) {
        try {
          await this.api(`/repos/${forkRepo}/git/refs`, {
            method: 'POST', body: { ref: `refs/heads/${branch}`, sha: baseSha },
          });
          break;
        } catch (e) {
          if (e.status !== 404) throw e;
          if (i >= 6) {
            throw new GitHubError(`${e.message} - fork ${forkRepo} (fork of ${fork.parent?.full_name ?? '?'}, `
              + `write access: ${fork.permissions?.push ?? '?'}), token scopes: ${this.scopes ?? '?'}`, 404);
          }
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    }

    onStep('Uploading files…');
    const tree = [];
    for (const c of changes) {
      if (c.remove) { tree.push({ path: c.path, mode: '100644', type: 'blob', sha: null }); continue; }
      if (c.fromSha) { tree.push({ path: c.path, mode: '100644', type: 'blob', sha: c.fromSha }); continue; }
      const blob = await this.api(`/repos/${forkRepo}/git/blobs`, {
        method: 'POST',
        body: c.bytes ? { content: toBase64(c.bytes), encoding: 'base64' } : { content: c.text, encoding: 'utf-8' },
      });
      tree.push({ path: c.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const newTree = await this.api(`/repos/${forkRepo}/git/trees`, {
      method: 'POST', body: { base_tree: baseCommit.tree.sha, tree },
    });
    const commit = await this.api(`/repos/${forkRepo}/git/commits`, {
      method: 'POST', body: { message, tree: newTree.sha, parents: [baseSha] },
    });
    await this.api(`/repos/${forkRepo}/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit.sha, force: Boolean(existing) } });

    if (existing) {
      onStep('Updating the pull request…');
      const pr = await this.api(`/repos/${owner}/${name}/pulls/${existing.number}`);
      return { ...pr, headSha: commit.sha };
    }
    onStep('Opening the pull request…');
    const pr = await this.api(`/repos/${owner}/${name}/pulls`, {
      method: 'POST',
      body: { title, body, head: `${login}:${branch}`, base: CONFIG.baseBranch, maintainer_can_modify: true },
    });
    return { ...pr, headSha: commit.sha };
  }

  /** State of a pull request and of its checks (check runs and commit statuses), for the Review tab. */
  async prStatus(number) {
    const pr = await this.api(`/repos/${CONFIG.repo}/pulls/${number}`);
    const sha = pr.head.sha;
    const [runs, statuses, comments] = await Promise.all([
      this.api(`/repos/${CONFIG.repo}/commits/${sha}/check-runs?per_page=50`).catch(() => ({ check_runs: [] })),
      this.api(`/repos/${CONFIG.repo}/commits/${sha}/status`).catch(() => ({ statuses: [] })),
      this.api(`/repos/${CONFIG.repo}/issues/${number}/comments?per_page=100`).catch(() => []),
    ]);
    const checks = [
      ...(runs.check_runs || []).map((r) => ({
        name: r.name, url: r.html_url,
        state: r.status !== 'completed' ? 'pending'
          : r.conclusion === 'action_required' ? 'waiting'
            : ['success', 'skipped', 'neutral'].includes(r.conclusion) ? 'success' : 'failure',
      })),
      ...(statuses.statuses || []).map((x) => ({
        name: x.context, url: x.target_url, description: x.description,
        state: x.state === 'success' ? 'success' : x.state === 'pending' ? 'pending' : 'failure',
      })),
    ];
    const comment = (Array.isArray(comments) ? comments : []).find((c) => c.body?.includes('<!-- app-conformity -->'));
    return {
      number, url: pr.html_url, head: sha, checks, conformityComment: comment?.body ?? null,
      state: pr.merged ? 'merged' : pr.state,
    };
  }
}

export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
