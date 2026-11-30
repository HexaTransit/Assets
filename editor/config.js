// Deployment settings of the editor. None of these values is secret.
export const CONFIG = {
  // Repository that receives the pull requests.
  repo: 'HexaTransit/Assets',
  baseBranch: 'main',
  // Public client id of the GitHub OAuth App (Settings > Developer settings).
  // Its callback URL must be the address of this page.
  clientId: 'Ov23liMdOFscVzlMhroa',
  // Address of the Cloudflare Worker in editor/worker/ (exchanges the OAuth code).
  workerUrl: '',
};
