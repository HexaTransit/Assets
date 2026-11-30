<?php
// Exchanges the GitHub OAuth `code` for an access token (web editor login).
// The browser cannot do it alone: the exchange needs the OAuth App's client secret.
//
// The secret is NOT in this repository nor in the published folder (the deployment
// rsync --delete would remove any file added there). It is read from a JSON file
// outside the web root, `/etc/hexatransit/editor-oauth.json` by default
// (override with the EDITOR_OAUTH_FILE environment variable):
//   {"client_id": "Ov23…", "client_secret": "…"}
// See editor/README.md.
//
// Nothing is stored or logged: the token is only forwarded to the visitor's browser.

declare(strict_types=1);

const ALLOWED_PREFIXES = [
    'https://hexatransit.fr/assets/editor/',
    // 'http://localhost:8080/editor/',   // local tests
];

function reply(int $status, array $body): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header('Allow: POST');
    reply(405, ['error' => 'POST only']);
}

// Same-origin requests only (the editor is served from the same site).
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$allowedOrigins = array_map(fn($p) => preg_replace('#^(https?://[^/]+)/.*$#', '$1', $p), ALLOWED_PREFIXES);
if ($origin !== '' && !in_array($origin, $allowedOrigins, true)) {
    reply(403, ['error' => 'Origin not allowed']);
}

$payload = json_decode((string) file_get_contents('php://input'), true);
$code = is_array($payload) ? ($payload['code'] ?? null) : null;
$redirect = is_array($payload) ? ($payload['redirect_uri'] ?? null) : null;
if (!is_string($code) || !preg_match('/^[A-Za-z0-9_-]{8,80}$/', $code)) {
    reply(400, ['error' => 'Invalid code']);
}
$redirectOk = false;
if (is_string($redirect)) {
    foreach (ALLOWED_PREFIXES as $prefix) {
        if ($redirect === $prefix) { $redirectOk = true; }
    }
}
if (!$redirectOk) {
    reply(400, ['error' => 'Invalid redirect_uri']);
}

$file = getenv('EDITOR_OAUTH_FILE') ?: '/etc/hexatransit/editor-oauth.json';
$conf = is_readable($file) ? json_decode((string) file_get_contents($file), true) : null;
if (!is_array($conf) || empty($conf['client_id']) || empty($conf['client_secret'])) {
    reply(500, ['error' => 'The editor login is not configured on the server']);
}

$ch = curl_init('https://github.com/login/oauth/access_token');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 15,
    CURLOPT_HTTPHEADER => ['Accept: application/json', 'Content-Type: application/json', 'User-Agent: assets-editor-auth'],
    CURLOPT_POSTFIELDS => json_encode([
        'client_id' => $conf['client_id'],
        'client_secret' => $conf['client_secret'],
        'code' => $code,
        'redirect_uri' => $redirect,
    ]),
]);
$raw = curl_exec($ch);
curl_close($ch);
$data = is_string($raw) ? json_decode($raw, true) : null;
if (!is_array($data) || empty($data['access_token'])) {
    reply(400, ['error' => is_array($data) && isset($data['error_description']) ? (string) $data['error_description'] : 'GitHub refused the code']);
}
reply(200, ['access_token' => $data['access_token']]);
