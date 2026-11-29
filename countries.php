<?php
// Liste des pays du dépôt (logo/<pays>/), pour le choix du pays de l'info
// trafic dans l'app :
//
// [{
//   "code": "fr",
//   "flag": "FR",                       pays du drapeau emoji (repli)
//   "name": {"fr": "France", "en": …},
//   "flagImage": "https://…/logo/fr/flag.png",
//   "shape": {"viewBox": [0, 0, 1000, 981], "path": "M…Z"},
//   "networks": 9                       réseaux ayant une info trafic
// }, …]
//
// flag.png et shape.svg (contour, voir
// .github/scripts/generate_country_shape.py) sont facultatifs : sans eux,
// "flagImage" / "shape" valent null.

require __DIR__ . DIRECTORY_SEPARATOR . 'networks.php';

$logoDir = logo_dir();

if (php_sapi_name() !== 'cli') {
    header('Content-Type: application/json; charset=utf-8');
}

/** viewBox et tracé du premier <path> d'un SVG, ou null. */
function read_shape(string $path)
{
    if (!is_file($path)) return null;
    $svg = (string) file_get_contents($path);
    if (!preg_match('/viewBox="([-\d.\s,]+)"/', $svg, $vb)) return null;
    if (!preg_match('/<path[^>]*\sd="([^"]+)"/', $svg, $d)) return null;
    $box = array_map('floatval', preg_split('/[\s,]+/', trim($vb[1])));
    if (count($box) !== 4) return null;
    return ['viewBox' => $box, 'path' => $d[1]];
}

// Réseaux ayant une info trafic, par pays
$counts = [];
foreach (networks($logoDir) as $network) {
    if (is_file($network['dir'] . DIRECTORY_SEPARATOR . 'trafic.json')) {
        $counts[$network['country']] = ($counts[$network['country']] ?? 0) + 1;
    }
}

$countries = [];
$codes = array_filter(scandir($logoDir), function ($c) use ($logoDir) {
    return $c[0] !== '.' && is_dir($logoDir . DIRECTORY_SEPARATOR . $c);
});
sort($codes);
foreach ($codes as $code) {
    $dir = $logoDir . DIRECTORY_SEPARATOR . $code;
    $info = read_json($dir . DIRECTORY_SEPARATOR . 'country.json');
    if (!is_array($info)) $info = [];
    $url = ASSETS_BASE_URL . 'logo/' . rawurlencode($code) . '/';
    $countries[] = [
        'code' => $code,
        'flag' => $info['flag'] ?? strtoupper($code),
        'name' => $info['name'] ?? new stdClass(),
        'flagImage' => is_file($dir . DIRECTORY_SEPARATOR . 'flag.png') ? $url . 'flag.png' : null,
        'shape' => read_shape($dir . DIRECTORY_SEPARATOR . 'shape.svg'),
        'networks' => $counts[$code] ?? 0,
    ];
}

echo json_encode($countries, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
