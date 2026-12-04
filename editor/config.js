// Deployment settings of the editor. None of these values is secret.
export const CONFIG = {
  // Repository that receives the pull requests.
  repo: 'HexaTransit/Assets',
  baseBranch: 'main',
  // Public client id of the GitHub OAuth App (Settings > Developer settings).
  // Its callback URL must be the address of this page.
  clientId: 'Ov23liMdOFscVzlMhroa',
  // Endpoint that exchanges the OAuth code for a token: token.php (same server)
  // or the address of the Cloudflare Worker + /token. See editor/README.md.
  tokenUrl: 'token.php',
  // Relay that downloads the GTFS of a Transitous feed and returns the shapes of some lines (Shapes tab,
  // "Generate from the GTFS"). Same server as the editor: allowed by connect-src 'self'.
  gtfsShapesUrl: '../gtfs_shapes.php',
  // Background of the map editor (Shapes tab). The tile server must be allowed by img-src in index.html.
  // The default is the OpenStreetMap standard layer: light, interactive use only (see its tile usage policy).
  tiles: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    maxZoom: 19,
  },
};
