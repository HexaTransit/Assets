# OAuth Worker of the Assets editor

The editor opens pull requests on behalf of the contributor, so it needs a
GitHub access token. GitHub's OAuth code exchange requires a client secret that
cannot live in a web page: this Worker does only that exchange.

## Set up (once, by a maintainer)

1. **GitHub OAuth App** — Settings → Developer settings → OAuth Apps → New.
   - Homepage URL: `https://hexatransit.fr/assets/editor/`
   - Authorization callback URL: `https://hexatransit.fr/assets/editor/`
   - Copy the **Client ID** and generate a **Client secret**.
2. **Worker** (free Cloudflare plan is enough):
   ```sh
   cd editor/worker
   # put the Client ID in wrangler.toml (GITHUB_CLIENT_ID) and the editor's origin in ALLOWED_ORIGINS
   npx wrangler deploy
   npx wrangler secret put GITHUB_CLIENT_SECRET
   ```
3. **Editor settings** — in `editor/config.js` set `tokenUrl` to the `*.workers.dev`
   address printed by `wrangler deploy` followed by `/token`, then merge.

This is the alternative to `token.php`; see `editor/README.md`.

## Notes

- Requested scope: `public_repo` (fork the repository and open a pull request).
  The token stays in the contributor's browser tab (`sessionStorage`).
- The Worker rejects any origin or redirect URI that is not in `ALLOWED_ORIGINS`
  and never stores or logs a token.
- To test locally, add `http://localhost:8080` to `ALLOWED_ORIGINS`, add it as a
  second OAuth App callback, and serve the repository root (`python -m http.server 8080`).
