#!/usr/bin/env python3
"""Vérifie l'organisation du dépôt : logo/<pays>/<réseau>/.

  - chaque dossier de logo/ est un code pays ISO 3166-1 en minuscules (« fr »)
    et contient un country.json valide, son drapeau (flag.png) et son
    contour (shape.svg, voir generate_country_shape.py) ;
  - chaque réseau est un dossier logo/<pays>/<réseau>/ ; son identifiant est
    « <pays>-<réseau> » (« fr-idf ») et doit être celui utilisé dans la
    colonne agency_id de lines_picto.csv et le companyId de trafic.json ;
  - aucun lines_picto.csv / trafic.json hors d'un dossier de réseau.
"""
import csv
import json
import os
import re
import sys

LOGO = 'logo'
COUNTRY = re.compile(r'^[a-z]{2}$')
FOLDER = re.compile(r'^[a-z0-9][a-z0-9-]*$')


def main():
    errors = []
    for country in sorted(os.listdir(LOGO)):
        cdir = os.path.join(LOGO, country)
        if not os.path.isdir(cdir):
            errors.append(f'{cdir}: fichier inattendu (logo/ ne contient que des dossiers pays)')
            continue
        if not COUNTRY.match(country):
            errors.append(f'{cdir}: le dossier doit être un code pays en minuscules (ex. « fr », « de »)')
            continue
        info_path = os.path.join(cdir, 'country.json')
        try:
            with open(info_path, encoding='utf-8') as f:
                info = json.load(f)
            if info.get('code') != country:
                errors.append(f'{info_path}: "code" doit valoir "{country}"')
            if not isinstance(info.get('name'), dict) or 'en' not in info['name']:
                errors.append(f'{info_path}: "name" doit donner le nom du pays par langue, dont "en"')
        except FileNotFoundError:
            errors.append(f'{info_path}: manquant')
        except json.JSONDecodeError as e:
            errors.append(f'{info_path}: JSON invalide ({e})')

        if not os.path.isfile(os.path.join(cdir, 'flag.png')):
            errors.append(f'{cdir}/flag.png: drapeau manquant (PNG, proportions officielles)')
        shape = os.path.join(cdir, 'shape.svg')
        if not os.path.isfile(shape):
            errors.append(f'{shape}: contour manquant '
                          '(python .github/scripts/generate_country_shape.py <pays> <A3>)')
        else:
            with open(shape, encoding='utf-8') as f:
                svg = f.read()
            if not re.search(r'viewBox="[-\d.\s,]+"', svg) or not re.search(r'<path[^>]*\sd="', svg):
                errors.append(f'{shape}: doit avoir une viewBox et un <path d="…">')

        for net in sorted(os.listdir(cdir)):
            ndir = os.path.join(cdir, net)
            if not os.path.isdir(ndir):
                if net not in ('country.json', 'flag.png', 'shape.svg'):
                    errors.append(f'{ndir}: fichier inattendu (un dossier par réseau)')
                continue
            if not FOLDER.match(net):
                errors.append(f'{ndir}: nom de réseau en minuscules, chiffres et tirets')
            network_id = f'{country}-{net}'

            csv_path = os.path.join(ndir, 'lines_picto.csv')
            if os.path.isfile(csv_path):
                with open(csv_path, encoding='utf-8-sig') as f:
                    ids = {row.get('agency_id') for row in csv.DictReader(f, delimiter=';')}
                bad = sorted(i for i in ids if i and i != network_id)
                if bad:
                    errors.append(f'{csv_path}: agency_id {bad} au lieu de « {network_id} »')

            trafic_path = os.path.join(ndir, 'trafic.json')
            if os.path.isfile(trafic_path):
                with open(trafic_path, encoding='utf-8-sig') as f:
                    data = json.load(f)
                for entry in data if isinstance(data, list) else [data]:
                    cid = entry.get('companyId') if isinstance(entry, dict) else None
                    if cid and cid != network_id:
                        errors.append(f'{trafic_path}: companyId « {cid} » au lieu de « {network_id} »')

    for dirpath, _, filenames in os.walk(LOGO):
        depth = os.path.relpath(dirpath, LOGO).count(os.sep)
        for fn in filenames:
            if fn in ('lines_picto.csv', 'trafic.json', 'transitous.json') and depth != 1:
                errors.append(f'{os.path.join(dirpath, fn)}: doit être à la racine du dossier du réseau (logo/<pays>/<réseau>/)')

    if errors:
        print('Organisation du dépôt incorrecte :')
        for e in errors:
            print(' -', e)
        return 1
    print('Organisation du dépôt correcte.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
