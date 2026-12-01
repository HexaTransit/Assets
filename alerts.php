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
//                "lines": [lineId…], "summary", "description",
//                "start", "end"}]}
// (summary, description, start, end : absents s'ils ne sont pas fournis).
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

/** Entrée de trafic.json du réseau (companyId), ou null. */
function alerts_network_entry(string $networkId): ?array
{
    foreach (networks(__DIR__ . DIRECTORY_SEPARATOR . 'logo') as $network) {
        $data = read_json($network['dir'] . DIRECTORY_SEPARATOR . 'trafic.json');
        if (!is_array($data)) continue;
        $entries = array_keys($data) === range(0, count($data) - 1) ? $data : [$data];
        foreach ($entries as $entry) {
            $id = $entry['companyId'] ?? $network['id'];
            if ($id === $networkId) return $entry;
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

const ALERT_SEVERE_EFFECTS = [1, 2, 3]; // NO_SERVICE, REDUCED_SERVICE, SIGNIFICANT_DELAYS

/** Réponse JSON (voir l'en-tête) à partir du flux protobuf. */
function alerts_build(string $networkId, string $feed, array $wanted, ?string $lang, int $updatedAt): string
{
    $groups = [];
    $counter = 0;
    foreach (gtfs_rt_alerts($feed, $lang) as $alert) {
        $lines = [];
        foreach ($alert['routes'] as $route) {
            if (isset($wanted[$route])) $lines[$route] = true;
        }
        if (!$lines) continue;
        $id = $alert['id'] !== '' ? $alert['id'] : 'alert-' . $counter++;
        $tokens = explode(':', $id);
        $n = count($tokens);
        $base = ($n >= 3 && ctype_digit($tokens[$n - 1]) && ctype_digit($tokens[$n - 2]))
            ? implode(':', array_slice($tokens, 0, $n - 2))
            : $id;
        if (isset($groups[$base])) {
            $groups[$base]['lines'] += $lines;
        } else {
            $groups[$base] = ['alert' => $alert, 'id' => $id, 'lines' => $lines];
        }
    }

    $out = [];
    foreach ($groups as $group) {
        $a = $group['alert'];
        $effect = $a['effect'];
        $severity = in_array($effect, ALERT_SEVERE_EFFECTS, true) ? 'severe'
            : ($effect === 8 ? 'unknown' : 'normal');
        if ($a['severityLevel'] === 4) $severity = 'severe';
        if ($a['severityLevel'] === 3) $severity = 'normal';

        $item = ['id' => $group['id'], 'severity' => $severity, 'lines' => array_keys($group['lines'])];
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

    return json_encode(
        ['v' => 1, 'network' => $networkId, 'updatedAt' => $updatedAt, 'alerts' => $out],
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
}

// ---------------------------------------------------------------------------

$cli = php_sapi_name() === 'cli';
if ($cli) {
    $opts = getopt('', ['network:', 'feed:', 'lang:']);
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

$entry = alerts_network_entry($networkId);
$feedUrl = is_array($entry) ? (string) ($entry['gtfsRTUrl'] ?? '') : '';
if ($feedUrl === '') alerts_fail(404, 'réseau inconnu ou sans flux temps réel');
$wanted = alerts_line_ids($entry);

// Test en ligne de commande sur un flux enregistré : pas de cache
if ($cli && $feedFile !== null) {
    echo alerts_build($networkId, (string) file_get_contents($feedFile), $wanted, $lang, time());
    exit;
}

// Cache partagé : une seule lecture du flux par minute, même si plusieurs
// téléphones demandent en même temps (verrou)
$cacheDir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'hexatransit-alerts';
@mkdir($cacheDir, 0700, true);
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
            $body = alerts_build($networkId, alerts_download($feedUrl), $wanted, $lang, time());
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
