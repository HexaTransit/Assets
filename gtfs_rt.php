<?php
// Lecture des alertes d'un flux GTFS-RT (protobuf), sans bibliothèque :
// seuls les champs utiles à l'info trafic sont décodés.
// Référence : https://gtfs.org/realtime/reference/

/** Lit un varint à $pos (avancé). Les entiers 64 bits tiennent en PHP. */
function pb_varint(string $buf, int &$pos): int
{
    $result = 0;
    $shift = 0;
    $len = strlen($buf);
    while ($pos < $len) {
        $byte = ord($buf[$pos++]);
        $result |= ($byte & 0x7F) << $shift;
        if ($byte < 0x80) return $result;
        $shift += 7;
        if ($shift > 63) break;
    }
    throw new RuntimeException('varint invalide');
}

/**
 * Champs d'un message : [[numéro, valeur], …] dans l'ordre du flux. Les
 * varints sont des entiers, les champs « length-delimited » des chaînes
 * (sous-message ou texte) ; les autres types sont ignorés.
 */
function pb_fields(string $buf): array
{
    $fields = [];
    $pos = 0;
    $len = strlen($buf);
    while ($pos < $len) {
        $key = pb_varint($buf, $pos);
        $field = $key >> 3;
        switch ($key & 7) {
            case 0:
                $fields[] = [$field, pb_varint($buf, $pos)];
                break;
            case 1:
                $pos += 8;
                break;
            case 2:
                $size = pb_varint($buf, $pos);
                if ($size < 0 || $pos + $size > $len) throw new RuntimeException('message tronqué');
                $fields[] = [$field, substr($buf, $pos, $size)];
                $pos += $size;
                break;
            case 5:
                $pos += 4;
                break;
            default:
                throw new RuntimeException('type de champ inconnu');
        }
    }
    return $fields;
}

/** Texte d'un TranslatedString : la langue demandée, sinon le premier non vide. */
function gtfs_rt_text(string $buf, ?string $language): ?string
{
    $first = null;
    foreach (pb_fields($buf) as [$f, $translation]) {
        if ($f !== 1) continue;
        $text = '';
        $lang = '';
        foreach (pb_fields($translation) as [$g, $v]) {
            if ($g === 1) $text = $v;
            if ($g === 2) $lang = $v;
        }
        if ($text === '') continue;
        if ($language !== null && strcasecmp($lang, $language) === 0) return $text;
        if ($first === null) $first = $text;
    }
    return $first;
}

/**
 * Alertes d'un flux GTFS-RT :
 * [['id', 'routes' => [route_id…], 'routeStops' => [route_id => [stop_id…] | null],
 *   'cause', 'effect', 'severityLevel', 'header', 'description', 'url',
 *   'periods' => [[début, fin]…]], …]
 * routeStops : pour chaque ligne, les arrêts nommés avec elle dans un même
 * informed_entity (« ligne 13 à Champs-Élysées ») ; null si au moins un
 * informed_entity vise la ligne sans arrêt (toute la ligne est touchée).
 * Les champs absents valent null (effect : 8 = UNKNOWN_EFFECT et cause : 1 =
 * UNKNOWN_CAUSE, leurs valeurs par défaut dans la spécification).
 */
function gtfs_rt_alerts(string $feed, ?string $language = null): array
{
    $alerts = [];
    foreach (pb_fields($feed) as [$f, $entity]) {
        if ($f !== 2) continue; // FeedMessage.entity
        $id = '';
        $alertBuf = null;
        $deleted = false;
        foreach (pb_fields($entity) as [$g, $v]) {
            if ($g === 1) $id = $v;
            if ($g === 2) $deleted = (bool) $v;
            if ($g === 5) $alertBuf = $v;
        }
        if ($alertBuf === null || $deleted) continue;

        $alert = [
            'id' => $id,
            'routes' => [],
            'routeStops' => [],
            'cause' => 1,
            'effect' => 8,
            'severityLevel' => null,
            'header' => null,
            'description' => null,
            'url' => null,
            'periods' => [],
        ];
        foreach (pb_fields($alertBuf) as [$g, $v]) {
            switch ($g) {
                case 1: // active_period
                    $start = null;
                    $end = null;
                    foreach (pb_fields($v) as [$h, $t]) {
                        if ($h === 1) $start = $t;
                        if ($h === 2) $end = $t;
                    }
                    $alert['periods'][] = [$start, $end];
                    break;
                case 5: // informed_entity (2 : route_id, 5 : stop_id)
                    $route = null;
                    $stop = null;
                    foreach (pb_fields($v) as [$h, $r]) {
                        if ($h === 2 && is_string($r) && $r !== '') $route = $r;
                        if ($h === 5 && is_string($r) && $r !== '') $stop = $r;
                    }
                    if ($route === null) break;
                    $alert['routes'][] = $route;
                    if ($stop === null) {
                        $alert['routeStops'][$route] = null;
                    } elseif (!array_key_exists($route, $alert['routeStops'])) {
                        $alert['routeStops'][$route] = [$stop];
                    } elseif ($alert['routeStops'][$route] !== null
                        && !in_array($stop, $alert['routeStops'][$route], true)) {
                        $alert['routeStops'][$route][] = $stop;
                    }
                    break;
                case 6:
                    $alert['cause'] = $v;
                    break;
                case 7:
                    $alert['effect'] = $v;
                    break;
                case 8:
                    $alert['url'] = gtfs_rt_text($v, $language);
                    break;
                case 10:
                    $alert['header'] = gtfs_rt_text($v, $language);
                    break;
                case 11:
                    $alert['description'] = gtfs_rt_text($v, $language);
                    break;
                case 14:
                    $alert['severityLevel'] = $v;
                    break;
            }
        }
        $alerts[] = $alert;
    }
    return $alerts;
}
