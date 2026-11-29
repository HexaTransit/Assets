<?php
// Concatène les lines_picto.csv de tous les réseaux (logo/<pays>/<réseau>/)
// en une seule sortie CSV. Voir networks.php pour l'organisation du dépôt.
//
//   - logoPath : chemin relatif → URL complète ;
//   - line_id  : publié une fois par flux Transitous du réseau
//     (transitous.json), sous la forme « <flux>_<route_id> ».

require __DIR__ . DIRECTORY_SEPARATOR . 'networks.php';

$logoDir = logo_dir();

if (php_sapi_name() !== 'cli') {
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="lines_picto.csv"');
}

// Construit en mémoire pour l'envoyer compressé, avec un ETag (send_body)
$out = fopen('php://temp', 'w+');
$firstHeaderPrinted = false;

foreach (networks($logoDir) as $network) {
    $path = $network['dir'] . DIRECTORY_SEPARATOR . 'lines_picto.csv';
    if (!is_file($path)) continue;
    $handle = fopen($path, 'r');
    if (!$handle) continue;

    $header = fgetcsv($handle, 0, ';');
    if ($header === false) {
        fclose($handle);
        continue;
    }
    // BOM UTF-8 éventuel sur la première cellule
    $header[0] = preg_replace('/^\xEF\xBB\xBF/', '', $header[0]);

    if (!$firstHeaderPrinted) {
        fputcsv($out, $header, ';');
        $firstHeaderPrinted = true;
    }

    $agencyIdIndex = array_search('agency_id', $header, true);
    $lineIdIndex = array_search('line_id', $header, true);
    if ($lineIdIndex === false) {
        $lineIdIndex = array_search('lineId', $header, true);
    }
    $logoIndex = array_search('logoPath', $header, true);

    $config = read_json($network['dir'] . DIRECTORY_SEPARATOR . 'transitous.json');
    $feeds = (is_array($config) && isset($config['feeds']) && is_array($config['feeds']))
        ? array_values(array_filter($config['feeds'], 'is_string'))
        : [];

    while (($row = fgetcsv($handle, 0, ';')) !== false) {
        if ($logoIndex !== false && isset($row[$logoIndex])) {
            $row[$logoIndex] = asset_url($row[$logoIndex], $network['url']);
        }

        if ($lineIdIndex === false || !isset($row[$lineIdIndex])) {
            fputcsv($out, $row, ';');
            continue;
        }

        if (!empty($feeds)) {
            // Une ligne par flux : un réseau peut être publié dans plusieurs flux
            foreach ($feeds as $feed) {
                $feedRow = $row;
                $feedRow[$lineIdIndex] = $feed . '_' . $row[$lineIdIndex];
                fputcsv($out, $feedRow, ';');
            }
            continue;
        }

        // Ancien format : "<agency_id>_<line_id>"
        if ($agencyIdIndex !== false && isset($row[$agencyIdIndex])) {
            $prefix = $row[$agencyIdIndex] . '_';
            if (strpos($row[$lineIdIndex], $prefix) !== 0) {
                $row[$lineIdIndex] = $prefix . $row[$lineIdIndex];
            }
        }

        fputcsv($out, $row, ';');
    }

    fclose($handle);
}

rewind($out);
send_body(stream_get_contents($out));
fclose($out);
