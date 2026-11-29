#!/usr/bin/env python3
"""Vérifie que chaque logo référencé existe dans le dépôt.

Logos vérifiés : `logoPath` des lines_picto.csv, `companyLogo`, `lineLogo`,
`lineLogoDark` et `logo` (en-têtes de groupe) des trafic.json. Un logo peut être donné (voir networks.php) :
  - relativement au dossier du réseau : « rer/RER_A.png » ;
  - relativement au dossier du dépôt : « /logo/fr/idf/rer/RER_A.png » ;
  - par une URL complète vers le dépôt : « https://hexatransit.fr/assets/… ».
Les autres URL (sites externes) et les icônes de l'app (« assets/… ») ne
sont pas vérifiées.
"""
import argparse
import csv
import json
import os
import sys

ASSETS_URL = 'https://hexatransit.fr/assets/'


def local_path(value, network_dir, repo_root):
    """Chemin local d'un logo, ou None s'il n'est pas dans le dépôt."""
    if not isinstance(value, str) or not value.strip():
        return None
    value = value.strip()
    if value.startswith(ASSETS_URL):
        return os.path.join(repo_root, value[len(ASSETS_URL):])
    if '://' in value or value.startswith('assets/'):
        return None
    if value.startswith('/'):
        return os.path.join(repo_root, value.lstrip('/'))
    return os.path.join(network_dir, value)


def logos_in_trafic(data):
    entries = data if isinstance(data, list) else [data]
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        yield entry.get('companyLogo')
        for group in entry.get('lines') or []:
            for item in group if isinstance(group, list) else []:
                if isinstance(item, dict):
                    yield item.get('lineLogo')
                    yield item.get('lineLogoDark')
                    yield item.get('logo')  # en-tête de groupe


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--logo-dir', default='logo')
    args = parser.parse_args()

    if not os.path.isdir(args.logo_dir):
        print(f'Logo directory "{args.logo_dir}" not found')
        return 1
    repo_root = os.path.dirname(os.path.abspath(args.logo_dir))

    missing = []
    checked = 0
    for dirpath, _, filenames in os.walk(args.logo_dir):
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            if fn == 'lines_picto.csv':
                with open(full, encoding='utf-8-sig') as f:
                    values = [row.get('logoPath') for row in csv.DictReader(f, delimiter=';')]
            elif fn == 'trafic.json':
                with open(full, encoding='utf-8-sig') as f:
                    values = list(logos_in_trafic(json.load(f)))
            else:
                continue
            checked += 1
            for value in values:
                path = local_path(value, dirpath, repo_root)
                if path and not os.path.isfile(os.path.normpath(path)):
                    missing.append((value, full))

    print(f'Checked {checked} file(s) under "{args.logo_dir}"')
    if missing:
        print(f'\nMissing logo files ({len(missing)}):')
        for value, src in missing:
            print(f' - {value}  (in {src})')
        return 1
    print('All logo files exist.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
