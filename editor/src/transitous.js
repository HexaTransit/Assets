// Read-only helpers on public Transitous data (CORS enabled).

const FEEDS = (cc) => `https://raw.githubusercontent.com/public-transport/transitous/main/feeds/${cc}.json`;
const API = 'https://api.transitous.org';

/** Feed ids ("fr-xxx") of a country, from the Transitous feed list. */
export async function listFeeds(cc) {
  const res = await fetch(FEEDS(cc));
  if (!res.ok) return [];
  const data = await res.json();
  return (data.sources || []).filter((s) => s.name).map((s) => `${cc}-${s.name}`).sort();
}

/**
 * URL of the static GTFS of a feed ("fr-xxx"), or null. Same choice as load_feed_urls of
 * check_transitous_routes.py: a "skip" source only when the feed has no other.
 */
export async function feedUrl(feed) {
  const [cc, ...rest] = feed.split('-');
  const name = rest.join('-');
  const res = await fetch(FEEDS(cc));
  if (!res.ok) return null;
  let found = null;
  for (const s of (await res.json()).sources || []) {
    if (s.name !== name || (s.spec ?? 'gtfs') !== 'gtfs' || !['http', 'url'].includes(s.type) || typeof s.url !== 'string') continue;
    const skip = s.skip === true;
    if (!found || (found.skip && !skip)) found = { url: s.url, skip };
  }
  return found && !found.skip ? found.url : null;
}

/** Stops matching a text. */
export async function searchStops(text) {
  const url = `${API}/api/v1/geocode?${new URLSearchParams({ text, type: 'STOP' })}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Transitous error ${res.status}`);
  return (await res.json()).slice(0, 12).map((p) => ({
    id: p.id, name: p.name, modes: p.modes || [],
    area: (p.areas || []).find((a) => a.default)?.name || '',
  }));
}

/**
 * Routes serving a stop. Transitous ids are "<feed>_<route_id>": `lineId` is the
 * route_id (what lines_picto.csv expects), `feed` the part before it.
 */
export async function stopRoutes(stopId, feeds) {
  const res = await fetch(`${API}/api/v6/stop?${new URLSearchParams({ stopId })}`);
  if (!res.ok) throw new Error(`Transitous error ${res.status}`);
  const data = await res.json();
  return (data.routes || []).map((r) => {
    const feed = feeds.find((f) => r.routeId.startsWith(`${f}_`)) || null;
    return {
      routeId: r.routeId,
      feed,
      lineId: feed ? r.routeId.slice(feed.length + 1) : null,
      shortName: r.routeShortName || '',
      longName: r.routeLongName || '',
      mode: r.mode,
      color: r.routeColor || '',
      textColor: r.routeTextColor || '',
    };
  });
}
