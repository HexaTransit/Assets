# Assets editor

Web page to contribute to this repository without Git (lines, feeds, rules,
logos). See the main README, section "Web editor". Published at
`https://hexatransit.fr/assets/editor/`.

## Login (maintainers, once)

The editor opens pull requests on behalf of the contributor, so it needs a GitHub
access token. GitHub's OAuth code exchange requires the OAuth App's client secret,
which cannot live in a web page. Two ways to do that exchange; use one:

### A. On the server (`token.php`, default)

1. **GitHub OAuth App** (already created): callback URL
   `https://hexatransit.fr/assets/editor/`.
2. On the server, outside the web root (the deployment `rsync --delete` would
   remove anything added to the published folder):
   ```sh
   sudo mkdir -p /etc/hexatransit
   sudo tee /etc/hexatransit/editor-oauth.json >/dev/null <<'EOF'
   {"client_id": "<Client ID>", "client_secret": "<Client secret>"}
   EOF
   sudo chown root:www-data /etc/hexatransit/editor-oauth.json   # the group of the PHP user
   sudo chmod 640 /etc/hexatransit/editor-oauth.json
   ```
3. `tokenUrl` in `config.js` is `token.php` (same origin: no CORS). PHP needs the
   `curl` extension, like `alerts.php`.

To test locally, uncomment `http://localhost:8080/editor/` in `token.php`, register
that URL as a second redirect URI of the OAuth App, and serve the repository root
(`php -S localhost:8080` or `python -m http.server`; `token.php` needs PHP).

### B. Cloudflare Worker (`worker/`)

Same exchange on Cloudflare's free plan, if the server cannot run it: see
[`worker/README.md`](worker/README.md), then set `tokenUrl` to the Worker address
followed by `/token`, and add its origin to `connect-src` in `index.html`.

## Notes

- Requested scope: `public_repo` (fork the repository and open a pull request).
  The token stays in the contributor's browser tab (`sessionStorage`) and expires.
- Neither option stores or logs a token.
- Tests: `node --test editor/tests/editor.test.mjs editor/tests/state.test.mjs editor/tests/dom.test.mjs editor/tests/shapes.test.mjs`.
