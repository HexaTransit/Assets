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
- Tests: `node --test editor/tests/*.test.mjs`.

## Map editor (Shapes tab)

- [Leaflet](https://leafletjs.com) 1.9.4 (BSD-2, see `vendor/leaflet/LICENSE`) is vendored in `vendor/leaflet/`: no script is
  loaded from a third-party site.
- The background map comes from `CONFIG.tiles` in `config.js` (default: the OpenStreetMap standard layer, with its attribution).
  That server is allowed by `img-src` in `index.html`: change both together to use another provider. The OpenStreetMap
  [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) allows light, interactive use like this one; a
  provider with a key or a self-hosted server is the answer if usage grows. Tiles are only requested when a map is open.

## Browser tests

`tests/e2e/` drives the real editor in Chrome (GitHub, Transitous and the tiles are answered locally from the files of this
repository), by hand and not in the CI:

```sh
cd editor/tests/e2e && npm install
node map-edit.mjs <path of this repository> <folder for the screenshots>     # points on the map
node line-tools.mjs <path of this repository> <folder for the screenshots>   # segments, revert, paste, simplify…
node screens.mjs <path of this repository> <folder for the screenshots>      # light and dark screenshots
```

## Drafts and links

- The work is kept in IndexedDB (key: GitHub account and repository) and offered back after a reload; it is cleared when the
  pull request is opened or when the visitor discards it. Nothing leaves the browser.
- `src/route.js` defines the links `#/<network>/<tab>/<line>`. The OAuth login keeps them (`startLogin` stores the hash).
- Before a submission, `GitHub.submit({ baseShas })` compares the blob id of every file to send with the ones read at the start
  (or saved in the draft): whole files are written, so a file that changed upstream is refused instead of being overwritten.

## Pull request follow-up

`GitHub.submit({ existing })` force-updates the branch of the pull request opened by the editor with a fresh commit on the base
branch (state of the base branch + the current work), after checking that the branch still points to the commit the editor
pushed last. `GitHub.prStatus()` reads the pull request, its check runs, its commit statuses (the `Data ↔ app conformity`
status of `app-conformity-run.yml`) and the comment of that workflow, which the Review tab shows.

## Generating paths from the GTFS (Shapes tab)

- `gtfs_shapes.php` (repository root, next to `alerts.php`) takes `POST {"feed", "routes"}`: it only downloads feeds of the
  Transitous list (never a URL from the client), keeps the GTFS 12 h in the system temp folder (300 MB at most, one download at
  a time per feed), and returns the distinct shapes of the routes, unrounded. PHP needs the `curl` and `zip` extensions.
  Test: `php gtfs_shapes.php --feed=fr-xxx --routes=A,B [--zip=file.zip]`.
- `src/gtfs.js` does the same from a .zip chosen by the contributor when the relay fails (zip read with `DecompressionStream`,
  CSV streamed: shapes.txt is never held whole in memory).
- `src/shapes-gen.js` is a port of `clean()` of `generate_line_shapes.py` (merge of the variants, Douglas-Peucker at 10 m,
  directions merged by `cover()`, redundant parallel pieces removed, hanging ends reconnected) and of its choice of lines (those that have a path, plus the
  lines without one when asked): it gives the same output, keep both in step.

## Images, countries, renames

- `src/image.js`: an SVG chosen as a logo or a flag is drawn on a canvas through an `<img>` (its scripts never run) and sent as a
  PNG of 512 px; SVG with `<script>`, `<foreignObject>`, `on…=` handlers or `javascript:` is refused.
- Editing a country writes `country.json` with its own layout (other keys kept), and replaces `flag.png` / `shape.svg` only when given.
- Renaming a network (`renameNetwork`) re-keys its draft, rewrites `agency_id` (text of untouched rows kept) and `companyId`, and
  moves every other file with its blob id (`fromSha` entries of the git tree: nothing is downloaded or uploaded again). The old
  folder is removed, uploads follow, and files found under the old folder still count as existing for the checks and previews.

## Alerts page

`src/groups.js` models the `lines` of trafic.json (groups: a header item, then lines) and mirrors the schema
(`.github/models/trafic.schema.json`) and the logo check; items identical to the repository's are not checked, so legacy data never
blocks a contribution. `state.groups` / `state.groupsBase` hold the edited and the original groups; the `lines` key is patched with
`patchTrafic` (key order and layout kept: changing one line name changes one line of the file). Images referenced by the groups are
sent with the pull request, and the lines of the groups are what the Shapes tab offers paths for.

The browser tests run in the CI (`.github/workflows/editor-tests.yml`, on every change of `editor/`): Chrome is preinstalled on the runner, and
the screenshots are kept as an artifact for a week.

## Security notes and known limits

- **Token scope.** The login asks for `public_repo`, the smallest classic OAuth scope that lets the editor fork the repository and open a
  pull request. It also lets the token write to any public repository the visitor can write to. The token lives in `sessionStorage` of
  the tab (gone when the tab closes) and expires after 8 h. A **GitHub App** (user-to-server token limited to forks and pull requests) would
  narrow it, at the price of every contributor installing the app on their fork: not done.
- **No third-party script.** Leaflet is vendored; the Content-Security-Policy (`index.html`) only allows this folder's scripts and styles,
  and network access to GitHub, Transitous, the Worker / `token.php` and the tile server. Images from contributors are checked by their
  bytes, SVG is rasterised without running it.
- **Drafts** are stored in the browser (IndexedDB), including uploaded images; log out and clear the site data on a shared computer.
- **GTFS route ids** (`line_id`) cannot be verified from the browser: Transitous has no endpoint that tells whether a route id exists, and
  the GTFS archives are too large and not served with CORS. The check runs in the CI of the pull request (`check_transitous_routes.py`) and
  its result is shown in the Review tab; the *Find lines from a stop* tool offers real route ids.
