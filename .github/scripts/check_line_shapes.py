#!/usr/bin/env python3
"""Vérifie le tracé des lignes (`shapes` de trafic.json, voir
generate_line_shapes.py) :

  - le fichier déclaré existe et est une FeatureCollection GeoJSON ;
  - chaque Feature a un `lineId` présent dans trafic.json, un seul tracé par
    ligne, une couleur « #RRGGBB » facultative et une géométrie
    LineString / MultiLineString en [longitude, latitude] ;
  - aucun shapes.geojson n'est présent sans être déclaré dans trafic.json.
"""
import json
import os
import re
import sys

LOGO = 'logo'
COLOR = re.compile(r'^#[0-9A-Fa-f]{6}$')
MAX_SIZE = 5 * 1024 * 1024


def check_point(p):
    return (isinstance(p, list) and len(p) >= 2
            and all(isinstance(v, (int, float)) for v in p[:2])
            and -180 <= p[0] <= 180 and -90 <= p[1] <= 90)


def check_file(path, line_ids):
    errors = []
    if os.path.getsize(path) > MAX_SIZE:
        errors.append(f'{path}: plus de 5 Mo, simplifier les tracés')
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
    except json.JSONDecodeError as e:
        return [f'{path}: JSON invalide ({e})']
    if data.get('type') != 'FeatureCollection' or not isinstance(data.get('features'), list):
        return [f'{path}: doit être une FeatureCollection']
    seen = set()
    for i, feat in enumerate(data['features']):
        where = f'{path}: Feature {i}'
        props = feat.get('properties') or {}
        line_id = props.get('lineId')
        if not line_id:
            errors.append(f'{where}: propriété "lineId" manquante')
            continue
        where = f'{path}: {line_id}'
        if line_id not in line_ids:
            errors.append(f'{where}: lineId absent de trafic.json')
        if line_id in seen:
            errors.append(f'{where}: plusieurs Features pour la même ligne')
        seen.add(line_id)
        if 'color' in props and not COLOR.match(str(props['color'])):
            errors.append(f'{where}: "color" doit être de la forme #RRGGBB')
        geom = feat.get('geometry') or {}
        if geom.get('type') == 'LineString':
            lines = [geom.get('coordinates')]
        elif geom.get('type') == 'MultiLineString':
            lines = geom.get('coordinates') or []
        else:
            errors.append(f'{where}: géométrie LineString ou MultiLineString attendue')
            continue
        if not lines or not all(isinstance(l, list) and len(l) >= 2 and all(map(check_point, l))
                                for l in lines):
            errors.append(f'{where}: coordonnées invalides (listes de [longitude, latitude])')
    return errors


def main():
    errors = []
    checked = 0
    for country in sorted(os.listdir(LOGO)):
        cdir = os.path.join(LOGO, country)
        if not os.path.isdir(cdir):
            continue
        for net in sorted(os.listdir(cdir)):
            ndir = os.path.join(cdir, net)
            trafic = os.path.join(ndir, 'trafic.json')
            if not os.path.isfile(trafic):
                continue
            with open(trafic, encoding='utf-8-sig') as f:
                data = json.load(f)
            entries = data if isinstance(data, list) else [data]
            line_ids = {str(item.get('lineId')) for e in entries for g in e.get('lines', [])
                        for item in (g if isinstance(g, list) else [g])
                        if isinstance(item, dict) and item.get('lineId')}
            declared = {e['shapes'] for e in entries if isinstance(e.get('shapes'), str)}
            for shapes in declared:
                if re.match(r'^[a-z][a-z0-9+.-]*://', shapes, re.I):
                    continue  # URL externe : non vérifiée
                path = (os.path.join(shapes.lstrip('/')) if shapes.startswith('/')
                        else os.path.join(ndir, shapes))
                if not os.path.isfile(path):
                    errors.append(f'{trafic}: "shapes" pointe vers {path}, introuvable')
                    continue
                checked += 1
                errors += check_file(path, line_ids)
            default = os.path.join(ndir, 'shapes.geojson')
            if os.path.isfile(default) and 'shapes.geojson' not in declared:
                errors.append(f'{default}: non déclaré dans trafic.json ("shapes": "shapes.geojson")')

    for e in errors:
        print(f'ERREUR {e}')
    print(f'{checked} fichier(s) de tracés vérifié(s), {len(errors)} erreur(s)')
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
