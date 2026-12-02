<?php
// Relais des alertes temps réel d'un réseau pour l'info trafic de l'app :
//
//   alerts.php?network=fr-idf[&lang=fr]
//
// Le flux GTFS-RT du réseau (gtfsRTUrl de trafic.json) est lu au plus une
// fois par minute pour tous les utilisateurs, et seules les alertes des
// lignes de trafic.json sont renvoyées, en JSON compressé avec un ETag
// (304 sans contenu si rien n'a changé). Pour l'IDF : quelques Ko au lieu
// des ~150 Ko du flux complet à chaque rafraîchissement.
//
// Réponse :
//   {"v": 1, "network": "fr-idf", "updatedAt": <secondes>,
//    "alerts": [{"id", "severity": "severe"|"normal"|"unknown",
//                "lines": [lineId…], "stops": {lineId: [stopId…]},
//                "summary", "description", "start", "end"}],
//    "places": {stopId: {"name", "lat", "lon"}}}
// (summary, description, start, end : absents s'ils ne sont pas fournis).
//
// stops : lignes que l'alerte ne touche qu'à certains arrêts (chaque
// informed_entity de la ligne nomme un stop_id : « station fermée »,
// « arrêt non desservi ») ; une ligne absente de stops est touchée en
// entier. places : position de ces arrêts, demandée une seule fois à
// Transitous (flux de transitous.json du réseau) puis gardée en cache.
//
// Mêmes règles que l'ancienne lecture du flux dans l'app :
//  - les alertes publiées en plusieurs exemplaires (identifiant terminé par
//    deux horodatages) sont regroupées ;
//  - gravité : « severe » si l'effet est NO_SERVICE, REDUCED_SERVICE ou
//    SIGNIFICANT_DELAYS, « unknown » s'il est inconnu, sinon « normal » ;
//    severity_level SEVERE / WARNING l'emporte ;
//  - description en HTML (texte brut entouré de <p>).
//
// En ligne de commande (tests) :
//   php alerts.php --network=fr-idf [--feed=fichier.pb] [--lang=fr]

require __DIR__ . DIRECTORY_SEPARATOR . 'networks.php';
require __DIR__ . DIRECTORY_SEPARATOR . 'gtfs_rt.php';

const ALERTS_TTL = 60;          // fraîcheur du flux (secondes)
const ALERTS_STALE_MAX = 1800;  // copie servie si le flux ne répond plus

function alerts_fail(int $code, string $message): void
{
    if (php_sapi_name() === 'cli') {
        fwrite(STDERR, $message . "\n");
        exit(1);
    }
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => $message]);
    exit;
}

/** Entrée de trafic.json du réseau (companyId) et son dossier, ou null. */
function alerts_network_entry(string $networkId): ?array
{
    foreach (networks(__DIR__ . DIRECTORY_SEPARATOR . 'logo') as $network) {
        $data = read_json($network['dir'] . DIRECTORY_SEPARATOR . 'trafic.json');
        if (!is_array($data)) continue;
        $entries = array_keys($data) === range(0, count($data) - 1) ? $data : [$data];
        foreach ($entries as $entry) {
            $id = $entry['companyId'] ?? $network['id'];
            if ($id === $networkId) return ['entry' => $entry, 'dir' => $network['dir']];
        }
    }
    return null;
}

/** lineId des lignes de trafic.json. */
function alerts_line_ids(array $entry): array
{
    $ids = [];
    foreach ($entry['lines'] ?? [] as $group) {
        foreach (is_array($group) ? $group : [] as $item) {
            if (is_array($item) && !empty($item['lineId'])) $ids[(string) $item['lineId']] = true;
        }
    }
    return $ids;
}

function alerts_download(string $url): string
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_ENCODING => '',
        CURLOPT_USERAGENT => 'HexaTransit-Alerts (+https://hexatransit.fr)',
    ]);
    $body = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    if (!is_string($body) || $status !== 200) {
        throw new RuntimeException("flux indisponible (HTTP $status)");
    }
    return $body;
}

const TRANSITOUS_STOP_URL = 'https://api.transitous.org/api/v6/stop?stopId=';
const PLACES_BUDGET = 4.0;      // secondes au plus passées à demander des arrêts par lecture du flux
const PLACES_RETRY = 86400;     // arrêt introuvable : redemandé au bout d'un jour

/**
 * Position des arrêts $stopIds (identifiants GTFS bruts du flux temps réel) :
 * [stopId => ['name', 'lat', 'lon']]. Cache permanent $cacheFile (un arrêt
 * ne bouge pas) ; les inconnus sont demandés à Transitous sous chaque flux
 * $feeds (« <flux>_<stop_id> ») jusqu'à ce que l'un réponde.
 *
 * Transitous répond en ~0,2 s par arrêt, sans gain notable en parallèle :
 * plus aucune requête n'est lancée passé PLACES_BUDGET secondes, pour ne pas
 * faire attendre le téléphone. Le reste est demandé aux lectures suivantes
 * du flux (une par minute) ; ensuite tout vient du cache.
 */
function alerts_places(array $stopIds, array $feeds, string $cacheFile): array
{
    $cache = is_file($cacheFile) ? json_decode((string) file_get_contents($cacheFile), true) : null;
    if (!is_array($cache)) $cache = [];
    $now = time();
    $missing = [];
    foreach ($stopIds as $id) {
        $known = $cache[$id] ?? null;
        if (is_array($known) && (isset($known['lat']) || $now - ($known['miss'] ?? 0) < PLACES_RETRY)) continue;
        $missing[] = $id;
    }
    if ($missing && $feeds) {
        $deadline = microtime(true) + PLACES_BUDGET;
        // Arrêts que chaque flux a déclarés inconnus (réponse 4xx)
        $unknown = array_fill_keys($missing, 0);
        foreach ($feeds as $feed) {
            if (!$missing || microtime(true) >= $deadline) break;
            $result = alerts_fetch_stops($feed, $missing, $deadline);
            foreach ($result['found'] as $id => $place) $cache[$id] = $place;
            foreach ($result['unknown'] as $id) $unknown[$id]++;
            $missing = array_values(array_diff($missing, array_keys($result['found'])));
        }
        // Introuvable dans tous les flux : pas redemandé avant un jour
        foreach ($missing as $id) {
            if ($unknown[$id] === count($feeds)) $cache[$id] = ['miss' => $now];
        }
        @file_put_contents($cacheFile . '.tmp', json_encode($cache, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        @rename($cacheFile . '.tmp', $cacheFile);
    }
    $out = [];
    foreach ($stopIds as $id) {
        if (isset($cache[$id]['lat'])) $out[$id] = $cache[$id];
    }
    return $out;
}

/**
 * Arrêts $stopIds demandés à Transitous dans le flux $feed, 4 à la fois,
 * jusqu'à $deadline : ['found' => [stopId => place], 'unknown' => [stopId…]]
 * (unknown : réponse 4xx, l'arrêt n'existe pas dans ce flux).
 */
function alerts_fetch_stops(string $feed, array $stopIds, float $deadline): array
{
    $multi = curl_multi_init();
    $handles = [];
    $found = [];
    $unknown = [];
    $queue = $stopIds;
    $start = function (string $id) use ($multi, &$handles, $feed) {
        $ch = curl_init(TRANSITOUS_STOP_URL . rawurlencode($feed . '_' . $id));
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => 10,
            CURLOPT_ENCODING => '',
            CURLOPT_USERAGENT => 'HexaTransit-Alerts (+https://hexatransit.fr)',
        ]);
        curl_multi_add_handle($multi, $ch);
        $handles[(int) $ch] = $id;
    };
    for ($i = 0; $i < 4 && $queue; $i++) $start(array_shift($queue));
    while ($handles) {
        curl_multi_exec($multi, $running);
        // Attente courte : sous Windows, select peut dormir tout le délai
        // quand une requête vient de démarrer
        if ($running && curl_multi_select($multi, 0.05) === -1) usleep(5000);
        while ($done = curl_multi_info_read($multi)) {
            $ch = $done['handle'];
            $id = $handles[(int) $ch];
            unset($handles[(int) $ch]);
            $body = curl_multi_getcontent($ch);
            $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            curl_multi_remove_handle($multi, $ch);
            curl_close($ch);
            $place = $status === 200 ? (json_decode((string) $body, true)['place'] ?? null) : null;
            if (is_array($place) && is_numeric($place['lat'] ?? null) && is_numeric($place['lon'] ?? null)) {
                $found[$id] = [
                    'name' => (string) ($place['name'] ?? ''),
                    'lat' => round((float) $place['lat'], 6),
                    'lon' => round((float) $place['lon'], 6),
                ];
            } elseif ($status >= 400 && $status < 500) {
                $unknown[] = $id;
            }
            if ($queue && microtime(true) < $deadline) $start(array_shift($queue));
        }
    }
    curl_multi_close($multi);
    return ['found' => $found, 'unknown' => $unknown];
}

const ALERT_SEVERE_EFFECTS = [1, 2, 3]; // NO_SERVICE, REDUCED_SERVICE, SIGNIFICANT_DELAYS

/** Réponse JSON (voir l'en-tête) à partir du flux protobuf. */
function alerts_build(string $networkId, string $feed, array $wanted, ?string $lang, int $updatedAt,
    ?callable $places = null): string
{
    $groups = [];
    $counter = 0;
    foreach (gtfs_rt_alerts($feed, $lang) as $alert) {
        // lineId => arrêts touchés, ou null (toute la ligne)
        $lines = [];
        foreach ($alert['routes'] as $route) {
            if (isset($wanted[$route])) $lines[$route] = $alert['routeStops'][$route] ?? null;
        }
        if (!$lines) continue;
        $id = $alert['id'] !== '' ? $alert['id'] : 'alert-' . $counter++;
        $tokens = explode(':', $id);
        $n = count($tokens);
        $base = ($n >= 3 && ctype_digit($tokens[$n - 1]) && ctype_digit($tokens[$n - 2]))
            ? implode(':', array_slice($tokens, 0, $n - 2))
            : $id;
        if (isset($groups[$base])) {
            // Exemplaires d'une même alerte : arrêts réunis, ligne entière
            // dès qu'un exemplaire la vise sans arrêt
            foreach ($lines as $line => $stops) {
                $known = $groups[$base]['lines'];
                if (!array_key_exists($line, $known)) {
                    $groups[$base]['lines'][$line] = $stops;
                } elseif ($stops === null || $known[$line] === null) {
                    $groups[$base]['lines'][$line] = null;
                } else {
                    $groups[$base]['lines'][$line] = array_values(array_unique(array_merge($known[$line], $stops)));
                }
            }
        } else {
            $groups[$base] = ['alert' => $alert, 'id' => $id, 'lines' => $lines];
        }
    }

    $out = [];
    $stopIds = [];
    foreach ($groups as $group) {
        $a = $group['alert'];
        $effect = $a['effect'];
        $severity = in_array($effect, ALERT_SEVERE_EFFECTS, true) ? 'severe'
            : ($effect === 8 ? 'unknown' : 'normal');
        if ($a['severityLevel'] === 4) $severity = 'severe';
        if ($a['severityLevel'] === 3) $severity = 'normal';

        $item = ['id' => $group['id'], 'severity' => $severity, 'lines' => array_keys($group['lines'])];
        $stops = array_filter($group['lines'], fn($s) => $s !== null);
        if ($stops) {
            $item['stops'] = (object) $stops; // objet JSON même si les lineId sont « 0 », « 1 »…
            foreach ($stops as $list) {
                foreach ($list as $id) $stopIds[$id] = true;
            }
        }
        // Valeurs GTFS-RT (effect : 1 NO_SERVICE… ; cause : 9 MAINTENANCE, 10 CONSTRUCTION…),
        // pour que l'appli classe l'alerte sans lire son texte, dans n'importe quelle langue
        if ($effect !== 8) $item['effect'] = $effect;
        if ($a['cause'] !== 1) $item['cause'] = $a['cause'];
        if ($a['header'] !== null) $item['summary'] = $a['header'];
        $text = $a['description'];
        if ($text !== null && $text !== '') {
            $item['description'] = strpos(ltrim($text), '<') === 0 ? $text : '<p>' . $text . '</p>';
        }
        if ($a['periods']) {
            [$start, $end] = $a['periods'][0];
            if ($start !== null) $item['start'] = $start;
            if ($end !== null) $item['end'] = $end;
        }
        $out[] = $item;
    }

    $response = ['v' => 1, 'network' => $networkId, 'updatedAt' => $updatedAt, 'alerts' => $out];
    if ($stopIds && $places !== null) {
        $found = $places(array_map('strval', array_keys($stopIds)));
        if ($found) $response['places'] = (object) $found;
    }
    return json_encode(
        $response,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
}

// ---------------------------------------------------------------------------

$cli = php_sapi_name() === 'cli';
if ($cli) {
    $opts = getopt('', ['network:', 'feed:', 'lang:', 'no-places']);
    $networkId = (string) ($opts['network'] ?? '');
    $lang = isset($opts['lang']) ? (string) $opts['lang'] : null;
    $feedFile = $opts['feed'] ?? null;
} else {
    $networkId = (string) ($_GET['network'] ?? '');
    $lang = isset($_GET['lang']) ? (string) $_GET['lang'] : null;
    $feedFile = null;
}
if (!preg_match('/^[a-z0-9][a-z0-9-]{0,63}$/', $networkId)) {
    alerts_fail(400, 'paramètre network invalide');
}
if ($lang !== null && !preg_match('/^[a-z]{2}$/', $lang)) $lang = null;

$network = alerts_network_entry($networkId);
$entry = $network['entry'] ?? null;
$feedUrl = is_array($entry) ? (string) ($entry['gtfsRTUrl'] ?? '') : '';
if ($feedUrl === '') alerts_fail(404, 'réseau inconnu ou sans flux temps réel');
$wanted = alerts_line_ids($entry);

$cacheDir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'hexatransit-alerts';
@mkdir($cacheDir, 0700, true);

// Position des arrêts touchés, par les flux Transitous du réseau
$transitous = read_json($network['dir'] . DIRECTORY_SEPARATOR . 'transitous.json');
$feeds = array_values(array_filter((array) ($transitous['feeds'] ?? []), 'is_string'));
$placesCache = $cacheDir . DIRECTORY_SEPARATOR . $networkId . '-places.json';
$places = ($cli && isset($opts['no-places'])) ? null
    : fn(array $ids) => alerts_places($ids, $feeds, $placesCache);

// Test en ligne de commande sur un flux enregistré : pas de cache du flux
if ($cli && $feedFile !== null) {
    echo alerts_build($networkId, (string) file_get_contents($feedFile), $wanted, $lang, time(), $places);
    exit;
}

// Cache partagé : une seule lecture du flux par minute, même si plusieurs
// téléphones demandent en même temps (verrou)
$cacheFile = $cacheDir . DIRECTORY_SEPARATOR . $networkId . ($lang ? "-$lang" : '') . '.json';

$fresh = function () use ($cacheFile): ?string {
    if (is_file($cacheFile) && time() - filemtime($cacheFile) < ALERTS_TTL) {
        $body = file_get_contents($cacheFile);
        return $body === false ? null : $body;
    }
    return null;
};

$body = $fresh();
if ($body === null) {
    $lock = fopen($cacheFile . '.lock', 'c');
    if ($lock) flock($lock, LOCK_EX);
    // Un autre appel a pu rafraîchir pendant l'attente du verrou
    $body = $fresh();
    if ($body === null) {
        try {
            $body = alerts_build($networkId, alerts_download($feedUrl), $wanted, $lang, time(), $places);
            file_put_contents($cacheFile . '.tmp', $body);
            rename($cacheFile . '.tmp', $cacheFile);
        } catch (Throwable $e) {
            // Flux en panne : la dernière copie, si elle n'est pas trop vieille
            if (is_file($cacheFile) && time() - filemtime($cacheFile) < ALERTS_STALE_MAX) {
                $body = file_get_contents($cacheFile);
            }
            if (!is_string($body)) {
                if ($lock) flock($lock, LOCK_UN);
                alerts_fail(502, 'flux temps réel indisponible');
            }
        }
    }
    if ($lock) {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

if (!$cli) header('Content-Type: application/json; charset=utf-8');
send_body($body);
