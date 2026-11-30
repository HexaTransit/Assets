// Links straight to a network, a tab or a line: #/fr-idf/shapes/IDFM%3AC01742
// (tab: browse, lines, rules, shapes or review). The address follows what you are doing, so it can be shared.

export const TABS = ['browse', 'lines', 'rules', 'alerts', 'shapes', 'review'];

const RE = /^#\/([a-z]{2}-[a-z0-9-]+)(?:\/(browse|lines|rules|alerts|shapes|review))?(?:\/(.+))?$/;

export function parseHash(hash) {
  const m = RE.exec(hash || '');
  if (!m) return null;
  let line = null;
  if (m[3]) { try { line = decodeURIComponent(m[3]); } catch { line = null; } }
  return { network: m[1], tab: m[2] || null, line };
}

export function buildHash({ network, tab, line }) {
  if (!network) return '';
  let h = `#/${network}`;
  if (tab && tab !== 'browse') h += `/${tab}`;
  if (line && (tab === 'lines' || tab === 'shapes')) h += `/${encodeURIComponent(line)}`;
  return h;
}

export const route = { network: null, tab: 'browse', line: null, pendingLine: null };

function sync() {
  try { history.replaceState(null, '', buildHash(route) || location.pathname + location.search); } catch { /* ignored */ }
}

/** Updates the address bar with the current place; the line is forgotten when the network changes. */
export function setRoute(partial) {
  if (partial.network !== undefined && partial.network !== route.network && partial.line === undefined) route.line = null;
  Object.assign(route, partial);
  sync();
}

/** The line of the link the editor was opened with: read once, by the tab that shows it. */
export function takeRouteLine() {
  const line = route.pendingLine;
  route.pendingLine = null;
  return line;
}
