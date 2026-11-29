<?php
// Fonctions communes à lines_picto.php et trafic.php.
//
// Organisation du dépôt : logo/<pays>/<dossier du réseau>/
//   - logo/fr/country.json : code du pays, drapeau, nom par langue ;
//   - logo/fr/idf/         : réseau « fr-idf » (identifiant = pays + dossier),
//     avec lines_picto.csv, trafic.json, transitous.json et ses images.
//
// Dans lines_picto.csv et trafic.json, les logos peuvent être donnés :
//   - relativement au dossier du réseau : « rer/RER_A.png » (recommandé) ;
//   - relativement au dossier logo/ : « /logo/fr/idf/rer/RER_A.png » ;
//   - par une URL complète : « https://… ».
// Les scripts publient toujours des URL complètes.

/** URL publique du dépôt (là où il est déployé). */
const ASSETS_BASE_URL = 'https://hexatransit.fr/assets/';

/** Dossier logo/ (ou celui passé en argument en ligne de commande). */
function logo_dir(): string
{
    $dir = __DIR__ . DIRECTORY_SEPARATOR . 'logo';
    if (php_sapi_name() === 'cli') {
        global $argv;
        if (isset($argv[1]) && $argv[1] !== '') {
            $dir = $argv[1];
        }
    }
    if (!is_dir($dir)) {
        $msg = "Directory not found: $dir\n";
        if (php_sapi_name() === 'cli') {
            fwrite(STDERR, $msg);
        } else {
            header('HTTP/1.1 500 Internal Server Error');
            echo $msg;
        }
        exit(2);
    }
    return $dir;
}

/** Lit un fichier JSON (sans BOM), ou null. */
function read_json(string $path)
{
    if (!is_file($path)) return null;
    $contents = preg_replace('/^\xEF\xBB\xBF/', '', (string) file_get_contents($path));
    $data = json_decode($contents, true);
    if (json_last_error() !== JSON_ERROR_NONE) {
        if (php_sapi_name() === 'cli') {
            fwrite(STDERR, "Warning: skipping invalid JSON file: $path\n");
        }
        return null;
    }
    return $data;
}

/**
 * Réseaux du dépôt, triés par pays puis par dossier :
 * [['id' => 'fr-idf', 'country' => 'fr', 'countryInfo' => [...],
 *   'dir' => chemin du dossier, 'url' => URL publique du dossier], ...]
 */
function networks(string $logoDir): array
{
    $networks = [];
    $countries = array_filter(scandir($logoDir), function ($c) use ($logoDir) {
        return $c[0] !== '.' && is_dir($logoDir . DIRECTORY_SEPARATOR . $c);
    });
    sort($countries);
    foreach ($countries as $country) {
        $countryDir = $logoDir . DIRECTORY_SEPARATOR . $country;
        $info = read_json($countryDir . DIRECTORY_SEPARATOR . 'country.json');
        if (!is_array($info)) $info = ['code' => $country];
        $folders = array_filter(scandir($countryDir), function ($n) use ($countryDir) {
            return $n[0] !== '.' && is_dir($countryDir . DIRECTORY_SEPARATOR . $n);
        });
        sort($folders);
        foreach ($folders as $folder) {
            $networks[] = [
                'id' => $country . '-' . $folder,
                'country' => $country,
                'countryInfo' => $info,
                'dir' => $countryDir . DIRECTORY_SEPARATOR . $folder,
                'url' => ASSETS_BASE_URL . 'logo/' . rawurlencode($country) . '/' . rawurlencode($folder) . '/',
            ];
        }
    }
    return $networks;
}

/** URL complète d'un logo donné en relatif (voir l'en-tête du fichier). */
function asset_url($value, string $networkUrl)
{
    if (!is_string($value) || $value === '') return $value;
    if (preg_match('#^[a-z][a-z0-9+.-]*://#i', $value)) return $value;
    // Icônes embarquées dans l'app (ex. assets/icons/transportMode/…)
    if (strpos($value, 'assets/') === 0) return $value;
    if ($value[0] === '/') return ASSETS_BASE_URL . ltrim($value, '/');
    return $networkUrl . $value;
}

/**
 * Envoie une réponse générée (JSON, CSV) en économisant les données mobiles :
 *  - ETag (empreinte du contenu) : l'app renvoie If-None-Match et reçoit
 *    « 304 Not Modified » sans contenu si rien n'a changé ;
 *  - compression gzip, que Cloudflare n'applique pas à tous les types
 *    (text/csv notamment).
 * En ligne de commande, le contenu est simplement affiché.
 */
function send_body(string $body): void
{
    if (php_sapi_name() === 'cli') {
        echo $body;
        return;
    }
    $etag = '"' . md5($body) . '"';
    header('ETag: ' . $etag);
    header('Cache-Control: no-cache');
    header('Vary: Accept-Encoding');
    // Cloudflare/Apache peuvent rendre l'ETag faible (W/) ou le suffixer
    // (-gzip) : on compare l'empreinte seule
    $sent = $_SERVER['HTTP_IF_NONE_MATCH'] ?? '';
    foreach (explode(',', $sent) as $candidate) {
        $candidate = preg_replace('#^\s*W/#', '', trim($candidate));
        $candidate = preg_replace('#-gzip"$#', '"', $candidate);
        if ($candidate === $etag) {
            http_response_code(304);
            return;
        }
    }
    $accept = $_SERVER['HTTP_ACCEPT_ENCODING'] ?? '';
    if (strlen($body) > 1024 && stripos($accept, 'gzip') !== false && function_exists('gzencode')) {
        $gz = gzencode($body, 6);
        if ($gz !== false) {
            header('Content-Encoding: gzip');
            header('Content-Length: ' . strlen($gz));
            echo $gz;
            return;
        }
    }
    header('Content-Length: ' . strlen($body));
    echo $body;
}
