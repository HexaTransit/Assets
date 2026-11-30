// Cloudflare Worker: exchanges the GitHub OAuth `code` for an access token.
// The browser cannot do it alone because the exchange needs the client secret.
//
// Variables (see wrangler.toml and README.md):
//   GITHUB_CLIENT_ID      public (vars)
//   GITHUB_CLIENT_SECRET  secret (`wrangler secret put GITHUB_CLIENT_SECRET`)
//   ALLOWED_ORIGINS       comma-separated origins of the editor
//
// The token is only forwarded to the visitor's browser; nothing is stored or logged.

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : 'null',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      Vary: 'Origin',
    };
    const json = (body, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/token') return json({ error: 'Not found' }, 404);
    if (!allowed.includes(origin)) return json({ error: 'Origin not allowed' }, 403);

    let payload;
    try { payload = await request.json(); } catch { return json({ error: 'Invalid request' }, 400); }
    const { code, redirect_uri: redirectUri } = payload || {};
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(code)) return json({ error: 'Invalid code' }, 400);
    // The redirect URI must belong to an allowed origin.
    let redirectOrigin = '';
    try { redirectOrigin = new URL(redirectUri).origin; } catch { /* rejected below */ }
    if (!allowed.includes(redirectOrigin)) return json({ error: 'Invalid redirect_uri' }, 400);

    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'assets-editor-auth' },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.access_token) return json({ error: data.error_description || 'GitHub refused the code' }, 400);
    return json({ access_token: data.access_token });
  },
};
