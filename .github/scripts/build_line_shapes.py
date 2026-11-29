#!/usr/bin/env python3
"""Construit, pour chaque tracé déclaré dans un trafic.json (`shapes`,
voir generate_line_shapes.py), sa version compacte publiée pour l'app :
`<nom>.min.json` à côté de `<nom>.geojson`. Lancé au déploiement ; le
fichier construit n'est pas versionné.

Format (≈ 4 fois plus léger que le GeoJSON, et rapide à lire sur mobile) :

    {"v": 1, "lines": [
      {"id": "IDFM:C01742", "name": "RER A", "color": "FF1400",
       "paths": ["<polyligne encodée>", …]}
    ]}

Les polylignes suivent l'algorithme « Encoded Polyline » de Google
(précision 5, soit ~1 m), que l'app sait déjà lire.

trafic.php publie le .min.json à la place du .geojson quand il existe.
"""
import json
import os
import re
import sys

LOGO = 'logo'


def _encode_value(v):
    v = ~(v << 1) if v < 0 else v << 1
    out = []
    while v >= 0x20:
        out.append(chr((0x20 | (v & 0x1F)) + 63))
        v >>= 5
    out.append(chr(v + 63))
    return ''.join(out)


def encode_polyline(points):
    """[[lon, lat], …] -> polyligne encodée (lat, lon, précision 5)."""
    out, plat, plon = [], 0, 0
    for lon, lat in points:
        ilat, ilon = round(lat * 1e5), round(lon * 1e5)
        out.append(_encode_value(ilat - plat) + _encode_value(ilon - plon))
        plat, plon = ilat, ilon
    return ''.join(out)


def compact(geojson):
    lines = []
    for feat in geojson.get('features', []):
        props = feat.get('properties') or {}
        geom = feat.get('geometry') or {}
        coords = ([geom.get('coordinates')] if geom.get('type') == 'LineString'
                  else geom.get('coordinates') or [])
        line = {'id': props['lineId']}
        if props.get('name'):
            line['name'] = props['name']
        if props.get('color'):
            line['color'] = str(props['color']).lstrip('#').upper()
        line['paths'] = [encode_polyline(p) for p in coords if len(p) >= 2]
        lines.append(line)
    return {'v': 1, 'lines': lines}


def main():
    built = 0
    for country in sorted(os.listdir(LOGO)):
        cdir = os.path.join(LOGO, country)
        if not os.path.isdir(cdir):
            continue
        for net in sorted(os.listdir(cdir)):
            trafic = os.path.join(cdir, net, 'trafic.json')
            if not os.path.isfile(trafic):
                continue
            with open(trafic, encoding='utf-8-sig') as f:
                data = json.load(f)
            for entry in data if isinstance(data, list) else [data]:
                shapes = entry.get('shapes')
                if (not isinstance(shapes, str) or not shapes.endswith('.geojson')
                        or re.match(r'^[a-z][a-z0-9+.-]*://', shapes, re.I)):
                    continue
                src = (shapes.lstrip('/') if shapes.startswith('/')
                       else os.path.join(cdir, net, shapes))
                with open(src, encoding='utf-8') as f:
                    out = compact(json.load(f))
                dst = src[:-len('.geojson')] + '.min.json'
                with open(dst, 'w', encoding='utf-8', newline='\n') as f:
                    json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
                print(f'{dst} : {os.path.getsize(src) // 1024} Ko -> '
                      f'{os.path.getsize(dst) // 1024} Ko')
                built += 1
    print(f'{built} tracé(s) construit(s)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
