<?php
// Tracés bruts des lignes d'un flux GTFS, pour l'onglet Shapes de l'éditeur
// (editor/src/shapes-gen.js), qui ne peut pas télécharger les GTFS lui-même :
// ils sont lourds et servis sans CORS.
//
//   POST gtfs_shapes.php   {"feed": "fr-xxx", "routes": ["route_id", …]}
//
// Seuls les flux de la liste publique de Transitous sont acceptés (le serveur
// ne télécharge jamais une URL fournie par le client). Le GTFS est gardé en
// cache GTFS_TTL secondes. Réponse :
//
//   {"v": 1, "feed": "fr-xxx", "url": <URL du GTFS>, "hasShapes": true,
//    "routes": {"<route_id>": {"color": "#RRGGBB"|null,
//                              "shapes": [[[lon, lat], …], …]}}}
//
// Les shapes de chaque ligne sont celles de ses trips (shapes.txt), distinctes,
// avec les coordonnées du fichier (sans arrondi : l'éditeur arrondit comme
// generate_line_shapes.py, en nettoyant les tracés).
// En cas d'erreur : {"error": "…", "url": <URL du GTFS si connue>}.
//
// En ligne de commande (tests) :
//   php gtfs_shapes.php --feed=fr-xxx --routes=A,B [--zip=fichier.zip]

const GTFS_TTL = 43200;                    // fraîcheur du GTFS en cache (secondes)
const GTFS_MAX_BYTES = 300 * 1024 * 1024;  // GTFS plus lourd : refusé
const FEEDS_TTL = 86400;                   // liste des flux Transitous
const FEEDS_URL = 'https://raw.githubusercontent.com/public-transport/transitous/main/feeds/%s.json';
const MAX_ROUTES = 5000;

function gs_fail(int $code, string $message, ?string $url = null): void
{
    if (php_sapi_name() === 'cli') {
        fwrite(STDERR, $message . "\n");
        exit(1);
    }
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode(['error' => $message, 'url' => $url], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function gs_curl(string $url, array $options): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, $options + [
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 5,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
        CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
        CURLOPT_USERAGENT => 'HexaTransit-Assets-Editor (+https://hexatransit.fr)',
    ]);
    $body = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $error = curl_error($ch);
    curl_close($ch);
    return [$body, $status, $error];
}

/**
 * URL du GTFS statique d'un flux Transitous (`fr-xxx`), ou null. Même choix
 * que load_feed_urls de check_transitous_routes.py : une source « skip »
 * n'est retenue que si le flux n'en a pas d'autre.
 */
function gs_feed_url(string $feed, string $cacheDir): ?string
{
    [$region, $name] = explode('-', $feed, 2);
    $cache = $cacheDir . DIRECTORY_SEPARATOR . "feeds-$region.json";
    $text = is_file($cache) && time() - filemtime($cache) < FEEDS_TTL ? file_get_contents($cache) : false;
    if ($text === false) {
        [$text, $status] = gs_curl(sprintf(FEEDS_URL, $region), [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30]);
        if (!is_string($text) || $status !== 200) {
            if (is_file($cache)) $text = file_get_contents($cache); // copie ancienne plutôt que rien
            else return null;
        } else {
            @file_put_contents($cache . '.tmp', $text);
            @rename($cache . '.tmp', $cache);
        }
    }
    $data = json_decode((string) $text, true);
    $found = null;
    foreach ($data['sources'] ?? [] as $src) {
        if (($src['name'] ?? null) !== $name || ($src['spec'] ?? 'gtfs') !== 'gtfs') continue;
        if (!in_array($src['type'] ?? '', ['http', 'url'], true) || !is_string($src['url'] ?? null)) continue;
        $skip = ($src['skip'] ?? false) === true;
        if ($found === null || ($found['skip'] && !$skip)) $found = ['url' => $src['url'], 'skip' => $skip];
    }
    return $found && !$found['skip'] ? $found['url'] : null;
}

/** Chemin local du GTFS de $url, téléchargé au besoin (un seul téléchargement à la fois par flux). */
function gs_download(string $url, string $cacheDir): string
{
    $zip = $cacheDir . DIRECTORY_SEPARATOR . sha1($url) . '.zip';
    $lock = fopen($zip . '.lock', 'c');
    if ($lock) flock($lock, LOCK_EX);
    try {
        if (is_file($zip) && time() - filemtime($zip) < GTFS_TTL) return $zip;
        $tmp = $zip . '.part';
        $out = fopen($tmp, 'wb');
        if (!$out) throw new RuntimeException('cache du serveur inaccessible');
        [, $status, $error] = gs_curl($url, [
            CURLOPT_FILE => $out,
            CURLOPT_TIMEOUT => 240,
            CURLOPT_MAXFILESIZE => GTFS_MAX_BYTES,
            CURLOPT_NOPROGRESS => false,
            // Taille inconnue à l'avance : on coupe en route
            CURLOPT_PROGRESSFUNCTION => fn($ch, $total, $done) => $done > GTFS_MAX_BYTES ? 1 : 0,
        ]);
        fclose($out);
        if ($status !== 200 || $error !== '') {
            @unlink($tmp);
            if (is_file($zip)) return $zip; // copie ancienne plutôt que rien
            throw new RuntimeException($error !== '' ? "téléchargement du GTFS impossible ($error)" : "téléchargement du GTFS impossible (HTTP $status)");
        }
        rename($tmp, $zip);
        return $zip;
    } finally {
        if ($lock) { flock($lock, LOCK_UN); fclose($lock); }
    }
}

/** Lignes d'un fichier CSV du zip (tableaux associatifs), ou null s'il manque. */
function gs_rows(ZipArchive $z, string $name): ?Generator
{
    $path = null;
    for ($i = 0; $i < $z->numFiles; $i++) {
        $n = $z->getNameIndex($i);
        if ($n === $name || str_ends_with($n, '/' . $name)) { $path = $n; break; }
    }
    if ($path === null) return null;
    return (function () use ($z, $path) {
        $f = $z->getStream($path);
        if (!$f) return;
        $header = fgetcsv($f, null, ',', '"', '');
        if (!$header) return;
        $header[0] = preg_replace('/^\xEF\xBB\xBF/', '', $header[0]);
        $header = array_map('trim', $header);
        $count = count($header);
        while (($row = fgetcsv($f, null, ',', '"', '')) !== false) {
            if ($row === [null]) continue; // ligne vide
            $row = array_slice(array_pad($row, $count, ''), 0, $count);
            yield array_combine($header, $row);
        }
        fclose($f);
    })();
}

function gs_color($value): ?string
{
    $v = ltrim(trim((string) $value), '#');
    return strlen($v) === 6 && ctype_xdigit($v) ? '#' . strtoupper($v) : null;
}

/** Tracés des lignes $wanted (route_id => true) du GTFS $zipPath. */
function gs_extract(string $zipPath, array $wanted): array
{
    $z = new ZipArchive();
    if ($z->open($zipPath, ZipArchive::RDONLY) !== true) throw new RuntimeException('le GTFS n’est pas un zip lisible');
    $colors = [];
    foreach (gs_rows($z, 'routes.txt') ?? [] as $r) {
        $id = $r['route_id'] ?? '';
        if (isset($wanted[$id])) $colors[$id] = gs_color($r['route_color'] ?? '');
    }
    $shapeIds = [];  // route_id => [shape_id => true]
    $needed = [];    // shape_id => true
    foreach (gs_rows($z, 'trips.txt') ?? [] as $t) {
        $id = $t['route_id'] ?? '';
        $shape = $t['shape_id'] ?? '';
        if ($shape !== '' && isset($wanted[$id])) { $shapeIds[$id][$shape] = true; $needed[$shape] = true; }
    }
    $rows = gs_rows($z, 'shapes.txt');
    if ($rows === null) { $z->close(); return ['hasShapes' => false, 'routes' => []]; }
    // Points en binaire (séquence, lon, lat) : 20 octets par point
    $points = [];
    foreach ($rows as $row) {
        $s = $row['shape_id'] ?? '';
        if (!isset($needed[$s])) continue;
        $points[$s] = ($points[$s] ?? '') . pack('Nee', (int) $row['shape_pt_sequence'],
            (float) $row['shape_pt_lon'], (float) $row['shape_pt_lat']);
    }
    $z->close();
    $lines = [];
    foreach ($points as $s => $packed) {
        $pts = [];
        foreach (str_split($packed, 20) as $p) $pts[] = unpack('Nseq/elon/elat', $p);
        usort($pts, fn($a, $b) => $a['seq'] <=> $b['seq']);
        $line = [];
        foreach ($pts as $p) {
            $pt = [$p['lon'], $p['lat']];
            if (!$line || end($line) !== $pt) $line[] = $pt;
        }
        if (count($line) >= 2) $lines[$s] = $line;
    }
    $routes = [];
    foreach ($shapeIds as $id => $ids) {
        $ids = array_keys($ids);
        sort($ids, SORT_STRING);
        $seen = [];
        $shapes = [];
        foreach ($ids as $s) {
            if (!isset($lines[$s])) continue;
            $key = md5(json_encode($lines[$s]));
            if (isset($seen[$key])) continue; // même tracé sous un autre shape_id
            $seen[$key] = true;
            $shapes[] = $lines[$s];
        }
        if ($shapes) $routes[$id] = ['color' => $colors[$id] ?? null, 'shapes' => $shapes];
    }
    return ['hasShapes' => true, 'routes' => $routes];
}

/**
 * Chargement du fichier de mapping pour un feed.
 * Retourne ['line_id' => 'route_id', …] ou [] si le fichier n'existe pas.
 */
function gs_load_mapping(string $feedId): array
{
    $mapFile = __DIR__ . DIRECTORY_SEPARATOR . 'gtfs-mapping' . DIRECTORY_SEPARATOR . "$feedId.txt";
    if (!is_file($mapFile)) return [];
    $result = [];
    $lines = explode("\n", file_get_contents($mapFile));
    foreach ($lines as $line) {
        $line = trim($line);
        if ($line === '' || str_starts_with($line, '#')) continue;
        $parts = preg_split('/\s+/', $line, 2);
        if (count($parts) === 2 && $parts[0] !== '' && $parts[1] !== '') {
            $result[$parts[0]] = $parts[1];
        }
    }
    return $result;
}

// ---------------------------------------------------------------------------

if (php_sapi_name() === 'cli') {
    $opts = getopt('', ['feed:', 'routes:', 'zip:']);
    $feed = (string) ($opts['feed'] ?? '');
    $routes = array_filter(explode(',', (string) ($opts['routes'] ?? '')), 'strlen');
    $localZip = $opts['zip'] ?? null;
} else {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') gs_fail(405, 'POST {"feed", "routes"} attendu');
    $input = json_decode((string) file_get_contents('php://input'), true);
    $feed = is_array($input) ? (string) ($input['feed'] ?? '') : '';
    $routes = is_array($input['routes'] ?? null) ? $input['routes'] : [];
    $localZip = null;
}
if (!preg_match('/^[a-z]{2}-[A-Za-z0-9._-]+$/', $feed)) gs_fail(400, 'flux invalide (attendu : « fr-xxx »)');
$routes = array_values(array_filter($routes, fn($r) => is_string($r) && $r !== ''));
if (!$routes || count($routes) > MAX_ROUTES) gs_fail(400, 'liste de lignes (route_id) vide ou trop longue');

@set_time_limit(300);
@ini_set('memory_limit', '1024M');
$cacheDir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'hexatransit-gtfs';
@mkdir($cacheDir, 0700, true);

$url = null;
try {
    if ($localZip !== null) $zip = $localZip;
    else {
        $url = gs_feed_url($feed, $cacheDir);
        if ($url === null) gs_fail(404, "$feed : flux inconnu de Transitous (ou sans GTFS statique)");
        $zip = gs_download($url, $cacheDir);
    }
    // Charger le mapping line_id → route_id (si disponible pour ce feed)
    $mapping = gs_load_mapping($feed);

    if ($mapping) {
        // Les $routes sont des line_id : filtrer ceux qui ont un mapping
        $routeIds = []; // route_id → line_id
        foreach ($routes as $lid) {
            if (isset($mapping[$lid])) {
                $routeIds[$mapping[$lid]] = $lid;
            }
        }
        if (!$routeIds) {
            $missing = implode(', ', $routes);
            gs_fail(400, "$feed : aucun des line_id fournis n'est dans le fichier de mapping ($missing)");
        }
        $out = gs_extract($zip, array_keys($routeIds));
        // Remapper les résultats : clé route_id → clé line_id
        $mapped = [];
        foreach ($out['routes'] as $routeId => $data) {
            $mapped[$routeIds[$routeId] ?? $routeId] = $data;
        }
        $out['routes'] = $mapped;
    } else {
        $out = gs_extract($zip, array_fill_keys($routes, true));
    }
} catch (Throwable $e) {
    gs_fail(502, "$feed : " . $e->getMessage(), $url);
}

$json = json_encode(['v' => 1, 'feed' => $feed, 'url' => $url] + $out,
    JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION);
if (php_sapi_name() !== 'cli') {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    if (str_contains($_SERVER['HTTP_ACCEPT_ENCODING'] ?? '', 'gzip') && function_exists('gzencode')) {
        header('Content-Encoding: gzip');
        $json = gzencode($json, 6);
    }
}
echo $json;
