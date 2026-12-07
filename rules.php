<?php
// Publie les règles propres aux réseaux (logo/<pays>/<réseau>/rules.json),
// indexées par flux Transitous (transitous.json du réseau) : l'app reste
// générique et applique ces règles aux données des flux concernés.
//
// Sortie :
//   {"version": 1, "global": {…règles de tous les flux},
//    "feeds": {"<flux>": {"network": "fr-sncf", …règles}}}
//
// Les logos (`logo` des marques, `modeLogos`) sont publiés en URL
// complètes. Voir README.md (« Network rules ») pour le format.

require __DIR__ . DIRECTORY_SEPARATOR . 'networks.php';

$logoDir = logo_dir();

if (php_sapi_name() !== 'cli') {
    header('Content-Type: application/json; charset=utf-8');
}

/** Règles d'un réseau, logos en URL complètes. */
function complete_rules(array $rules, array $network): array
{
    $url = $network['url'];
    if (isset($rules['brands']) && is_array($rules['brands'])) {
        foreach ($rules['brands'] as $i => $brand) {
            if (is_array($brand) && isset($brand['logo'])) {
                $rules['brands'][$i]['logo'] = asset_url($brand['logo'], $url);
            }
        }
    }
    if (isset($rules['operators']) && is_array($rules['operators'])) {
        foreach ($rules['operators'] as $i => $operator) {
            if (is_array($operator) && isset($operator['logo'])) {
                $rules['operators'][$i]['logo'] = asset_url($operator['logo'], $url);
            }
        }
    }
    if (isset($rules['modeLogos']) && is_array($rules['modeLogos'])) {
        foreach ($rules['modeLogos'] as $mode => $logo) {
            $rules['modeLogos'][$mode] = asset_url($logo, $url);
        }
    }
    return $rules;
}

/** Fusionne [b] dans [a] : listes mises bout à bout, le reste gardé de [a]. */
function merge_rules(array $a, array $b): array
{
    foreach ($b as $key => $value) {
        if (!isset($a[$key])) {
            $a[$key] = $value;
        } elseif (is_array($a[$key]) && is_array($value)) {
            $a[$key] = array_values($a[$key]) === $a[$key]
                ? array_merge($a[$key], $value)
                : $a[$key] + $value;
        }
    }
    return $a;
}

// Règles valables pour tous les flux (rules_global.json), que les règles d'un
// réseau complètent : catégories de trains, par exemple
$global = read_json(__DIR__ . DIRECTORY_SEPARATOR . 'rules_global.json');
if (!is_array($global)) $global = [];

$feeds = [];
foreach (networks($logoDir) as $network) {
    $rules = read_json($network['dir'] . DIRECTORY_SEPARATOR . 'rules.json');
    if (!is_array($rules)) continue;
    $config = read_json($network['dir'] . DIRECTORY_SEPARATOR . 'transitous.json');
    $networkFeeds = (is_array($config) && isset($config['feeds']) && is_array($config['feeds']))
        ? array_filter($config['feeds'], 'is_string')
        : [];
    $rules = ['network' => $network['id']] + complete_rules($rules, $network);
    foreach ($networkFeeds as $feed) {
        $feeds[$feed] = isset($feeds[$feed]) ? merge_rules($feeds[$feed], $rules) : $rules;
    }
}
ksort($feeds);

send_body(json_encode(
    ['version' => 1, 'global' => (object) $global, 'feeds' => (object) $feeds],
    JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE
));
