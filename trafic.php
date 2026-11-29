<?php
// Fusionne les trafic.json de tous les réseaux (logo/<pays>/<réseau>/) en
// une seule liste JSON. Voir networks.php pour l'organisation du dépôt.
//
// Chaque entrée reçoit en plus :
//   - country     : code du pays (« fr ») ;
//   - countryName : nom du pays par langue ({"fr": "France", …}) ;
//   - countryFlag : pays du drapeau (« FR ») ;
//   - alerts      : URL du relais des alertes (alerts.php), si le réseau a
//     un flux GTFS-RT.
// Les logos (companyLogo, lineLogo, lineLogoDark, logo des en-têtes de
// groupe) et le tracé des lignes
// (shapes) sont publiés en URL complètes. La liste est triée par pays puis par companyId.

require __DIR__ . DIRECTORY_SEPARATOR . 'networks.php';

$logoDir = logo_dir();

if (php_sapi_name() !== 'cli') {
    header('Content-Type: application/json; charset=utf-8');
    header('Content-Disposition: attachment; filename="trafic.json"');
}

function is_list_array(array $arr): bool
{
    return $arr === [] || array_keys($arr) === range(0, count($arr) - 1);
}

/** Complète une entrée de trafic.json : pays et URL des logos. */
function complete_entry(array $entry, array $network): array
{
    $url = $network['url'];
    $info = $network['countryInfo'];
    $entry['country'] = $network['country'];
    $entry['countryName'] = $info['name'] ?? new stdClass();
    $entry['countryFlag'] = $info['flag'] ?? strtoupper($network['country']);
    // Alertes temps réel par le relais du serveur (alerts.php) : flux lu une
    // fois par minute pour tous, filtré sur les lignes du réseau
    if (!empty($entry['gtfsRTUrl']) && !empty($entry['companyId'])) {
        $entry['alerts'] = ASSETS_BASE_URL . 'alerts.php?network=' . rawurlencode($entry['companyId']);
    }
    // Tracé : la version compacte construite au déploiement
    // (build_line_shapes.py) si elle existe, sinon le GeoJSON
    if (isset($entry['shapes']) && is_string($entry['shapes'])
        && substr($entry['shapes'], -8) === '.geojson'
        && !preg_match('#^[a-z][a-z0-9+.-]*://#i', $entry['shapes'])) {
        $min = substr($entry['shapes'], 0, -8) . '.min.json';
        $path = $min[0] === '/'
            ? __DIR__ . $min
            : $network['dir'] . DIRECTORY_SEPARATOR . $min;
        if (is_file($path)) $entry['shapes'] = $min;
    }
    foreach (['companyLogo', 'shapes'] as $key) {
        if (isset($entry[$key])) {
            $entry[$key] = asset_url($entry[$key], $url);
        }
    }
    if (isset($entry['lines']) && is_array($entry['lines'])) {
        foreach ($entry['lines'] as $g => $group) {
            if (!is_array($group)) continue;
            foreach ($group as $i => $item) {
                if (!is_array($item)) continue;
                // lineLogo/lineLogoDark des lignes, logo des en-têtes de groupe
                foreach (['lineLogo', 'lineLogoDark', 'logo'] as $key) {
                    if (isset($item[$key]) && is_string($item[$key])) {
                        $entry['lines'][$g][$i][$key] = asset_url($item[$key], $url);
                    }
                }
            }
        }
    }
    return $entry;
}

$merged = [];
foreach (networks($logoDir) as $network) {
    $data = read_json($network['dir'] . DIRECTORY_SEPARATOR . 'trafic.json');
    if (!is_array($data)) continue;
    $entries = is_list_array($data) ? $data : [$data];
    foreach ($entries as $entry) {
        if (is_array($entry)) {
            $merged[] = complete_entry($entry, $network);
        }
    }
}

// Ordre stable : pays, puis companyId
usort($merged, function ($a, $b) {
    $c = strcmp($a['country'] ?? '', $b['country'] ?? '');
    return $c !== 0 ? $c : strcmp($a['companyId'] ?? '', $b['companyId'] ?? '');
});

// Sans indentation : moins à transférer et à lire sur mobile
$output = json_encode($merged, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
if ($output === false) {
    $msg = 'Error encoding merged JSON: ' . json_last_error_msg();
    if (php_sapi_name() === 'cli') {
        fwrite(STDERR, $msg . "\n");
    } else {
        header('HTTP/1.1 500 Internal Server Error');
        echo $msg;
    }
    exit(3);
}

send_body($output);
