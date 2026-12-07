#!/usr/bin/env python3
"""Vérifie les règles des réseaux (logo/<pays>/<réseau>/rules.json).

Voir README.md (« Network rules ») pour le format. Contrôles :
  - champs connus, types attendus ;
  - expressions régulières valides (syntaxe commune à Python et Dart) ;
  - modes MOTIS valides ;
  - logos présents dans le dépôt ;
  - icônes de repère connues de l'app ;
  - réseau avec un transitous.json (les règles s'appliquent à ses flux).
"""
import json
import os
import re
import sys

LOGO = 'logo'

MODES = {
    'TRAM', 'SUBWAY', 'FERRY', 'AIRPLANE', 'BUS', 'COACH', 'RAIL',
    'HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL', 'REGIONAL_FAST_RAIL',
    'REGIONAL_RAIL', 'SUBURBAN', 'FUNICULAR', 'AERIAL_LIFT', 'OTHER', 'METRO',
    'CABLE_CAR',
}

# Icônes de repère embarquées dans l'app (modeAssets)
MARKER_ICONS = {
    'bus', 'tram', 'metro', 'rer', 'train', 'ferry', 'cable',
}

FIELDS = {'modeFixes', 'brands', 'modeLogos', 'missionCode', 'copiedLines', 'markerIcons',
          'trainCategories', 'serviceBadges', 'operators'}

# Règles valables pour tous les flux (rules_global.json à la racine)
GLOBAL_FIELDS = {'trainCategories'}
CATEGORY = re.compile(r'^[A-Za-z]{1,5}$')
HEX_COLOR = re.compile(r'^#?[0-9A-Fa-f]{6}$')


def check_categories(errors, where, value):
    if not isinstance(value, list) or not all(isinstance(c, str) and CATEGORY.match(c) for c in value):
        errors.append(f'{where}: liste de catégories de trains attendue (1 à 5 lettres : « ICE », « RJX »)')


def check_regex(errors, where, value):
    if not isinstance(value, str) or not value:
        errors.append(f'{where}: expression régulière attendue')
        return
    try:
        re.compile(value)
    except re.error as e:
        errors.append(f'{where}: expression régulière invalide ({e})')


def check_modes(errors, where, value):
    if value is None:
        return
    if not isinstance(value, list) or not all(isinstance(m, str) for m in value):
        errors.append(f'{where}: liste de modes attendue')
        return
    for m in value:
        if m not in MODES:
            errors.append(f'{where}: mode inconnu « {m} »')


def check_logo(errors, where, value, network_dir):
    if not isinstance(value, str) or not value:
        errors.append(f'{where}: chemin de logo attendu')
        return
    if '://' in value:
        return
    path = (os.path.join(value.lstrip('/')) if value.startswith('/')
            else os.path.join(network_dir, value))
    if not os.path.isfile(path):
        errors.append(f'{where}: logo introuvable ({path})')


def check_file(path, network_dir):
    errors = []
    with open(path, encoding='utf-8-sig') as f:
        try:
            rules = json.load(f)
        except json.JSONDecodeError as e:
            return [f'{path}: JSON invalide ({e})']
    if not isinstance(rules, dict):
        return [f'{path}: objet JSON attendu']
    for key in rules:
        if key not in FIELDS:
            errors.append(f'{path}: champ inconnu « {key} »')
    if not os.path.isfile(os.path.join(network_dir, 'transitous.json')):
        errors.append(f'{path}: transitous.json manquant (les règles valent pour ses flux)')

    for i, fix in enumerate(rules.get('modeFixes', [])):
        where = f'{path}: modeFixes[{i}]'
        check_regex(errors, f'{where}.match', fix.get('match'))
        check_modes(errors, f'{where}.mode', [fix.get('mode')])
        check_modes(errors, f'{where}.fromModes', fix.get('fromModes'))

    names = set()
    for i, brand in enumerate(rules.get('brands', [])):
        where = f'{path}: brands[{i}]'
        check_regex(errors, f'{where}.match', brand.get('match'))
        name = brand.get('name')
        if not isinstance(name, str) or not name.strip():
            errors.append(f'{where}.name: nom de la marque attendu')
        elif name in names:
            errors.append(f'{where}.name: « {name} » déjà utilisé')
        names.add(name)
        check_modes(errors, f'{where}.modes', brand.get('modes'))
        if 'logo' in brand:
            check_logo(errors, f'{where}.logo', brand['logo'], network_dir)

    for i, operator in enumerate(rules.get('operators', [])):
        where = f'{path}: operators[{i}]'
        if not isinstance(operator, dict):
            errors.append(f'{where}: objet attendu')
            continue
        check_regex(errors, f'{where}.match', operator.get('match'))
        name = operator.get('name')
        if not isinstance(name, str) or not name.strip():
            errors.append(f'{where}.name: nom de l\'opérateur attendu')
        check_logo(errors, f'{where}.logo', operator.get('logo'), network_dir)

    mode_logos = rules.get('modeLogos', {})
    if not isinstance(mode_logos, dict):
        errors.append(f'{path}: modeLogos doit associer un mode à un logo')
    else:
        for mode, logo in mode_logos.items():
            check_modes(errors, f'{path}: modeLogos', [mode])
            check_logo(errors, f'{path}: modeLogos.{mode}', logo, network_dir)

    if 'missionCode' in rules:
        check_regex(errors, f'{path}: missionCode', rules['missionCode'])

    if 'trainCategories' in rules:
        check_categories(errors, f'{path}: trainCategories', rules['trainCategories'])

    copied = rules.get('copiedLines', [])
    if not isinstance(copied, list) or not all(isinstance(c, str) and c for c in copied):
        errors.append(f'{path}: copiedLines doit être une liste de noms de lignes')

    for i, badge in enumerate(rules.get('serviceBadges', [])):
        where = f'{path}: serviceBadges[{i}]'
        if not isinstance(badge, dict):
            errors.append(f'{where}: objet attendu')
            continue
        check_regex(errors, f'{where}.match', badge.get('match'))
        for key in ('color', 'textColor'):
            value = badge.get(key)
            if key == 'color' and value is None:
                errors.append(f'{where}.color: couleur hexadécimale attendue (« D32F2F »)')
            elif value is not None and not (isinstance(value, str) and HEX_COLOR.match(value)):
                errors.append(f'{where}.{key}: couleur hexadécimale attendue (« D32F2F »)')

    for i, marker in enumerate(rules.get('markerIcons', [])):
        where = f'{path}: markerIcons[{i}]'
        check_regex(errors, f'{where}.lines', marker.get('lines'))
        check_modes(errors, f'{where}.modes', marker.get('modes'))
        name = marker.get('name')
        if name is not None and (not isinstance(name, str) or not name.strip()):
            errors.append(f'{where}.name: nom attendu (« RER »)')
        if marker.get('icon') not in MARKER_ICONS:
            errors.append(f'{where}.icon: icône inconnue « {marker.get("icon")} » '
                          f'({", ".join(sorted(MARKER_ICONS))})')
    return errors


def check_global(path):
    if not os.path.isfile(path):
        return []
    try:
        with open(path, encoding='utf-8-sig') as f:
            rules = json.load(f)
    except json.JSONDecodeError as e:
        return [f'{path}: JSON invalide ({e})']
    if not isinstance(rules, dict):
        return [f'{path}: objet JSON attendu']
    errors = [f'{path}: champ inconnu « {k} » ({", ".join(sorted(GLOBAL_FIELDS))})'
              for k in rules if k not in GLOBAL_FIELDS]
    if 'trainCategories' in rules:
        check_categories(errors, f'{path}: trainCategories', rules['trainCategories'])
    return errors


def main():
    errors = check_global('rules_global.json')
    count = 0
    for country in sorted(os.listdir(LOGO)):
        cdir = os.path.join(LOGO, country)
        if not os.path.isdir(cdir):
            continue
        for net in sorted(os.listdir(cdir)):
            ndir = os.path.join(cdir, net)
            path = os.path.join(ndir, 'rules.json')
            if os.path.isfile(path):
                count += 1
                errors += check_file(path, ndir)
    if errors:
        print('Règles des réseaux incorrectes :')
        for e in errors:
            print(' -', e)
        return 1
    print(f'Règles des réseaux correctes ({count} fichier(s)).')
    return 0


if __name__ == '__main__':
    sys.exit(main())
