#!/usr/bin/env python3
"""Réduit les images publiées pour l'app (lancé au déploiement, sur la copie
du dépôt qui est envoyée au serveur : les originaux versionnés ne changent
pas, les URL non plus).

Les pictos sont souvent fournis en 3000 px alors que l'app les affiche à
24–64 dp : ~75 Ko à télécharger et ~36 Mo de mémoire à décoder chacun.
Plus grand côté conservé :
  - pictos de lignes (sous-dossiers d'un réseau : metro/, bus/…) : 256 px ;
  - logos de réseau et drapeaux (racine d'un réseau ou d'un pays) : 768 px.

Une image n'est réécrite que si elle dépasse la limite et que le résultat
est plus léger. Nécessite Pillow (pip install Pillow).

  python .github/scripts/build_images.py            # réduit sur place
  python .github/scripts/build_images.py --dry-run  # n'affiche que le gain
  python .github/scripts/build_images.py --cache .cache/images

Avec --cache, le résultat de chaque image est mémorisé selon le contenu du
fichier : seules les images nouvelles ou modifiées sont recompressées (le
dossier est conservé entre deux déploiements par actions/cache). Les entrées
qui ne servent plus sont supprimées pour que le cache ne grossisse pas.
"""
import argparse
import hashlib
import io
import os
import sys
from concurrent.futures import ProcessPoolExecutor

from PIL import Image

LOGO = 'logo'
PICTO_MAX = 256
LOGO_MAX = 768
EXTENSIONS = ('.png', '.jpg', '.jpeg', '.webp')


def limit_for(path):
    # logo/<pays>/<fichier> ou logo/<pays>/<réseau>/<fichier> : logos ;
    # plus profond : pictos de lignes
    depth = len(os.path.relpath(path, LOGO).split(os.sep))
    return LOGO_MAX if depth <= 3 else PICTO_MAX


def shrink(path, limit):
    """Contenu réduit de l'image, ou None s'il n'y a rien à gagner."""
    with Image.open(path) as im:
        if max(im.size) <= limit:
            return None
        fmt = im.format
        im.load()
        # Palette : on passe en RGBA pour un redimensionnement lissé
        if im.mode in ('P', 'LA', 'L', '1'):
            im = im.convert('RGBA')
        im.thumbnail((limit, limit), Image.LANCZOS)
        buf = io.BytesIO()
        if fmt == 'JPEG':
            im.convert('RGB').save(buf, 'JPEG', quality=88, optimize=True)
        elif fmt == 'WEBP':
            im.save(buf, 'WEBP', quality=88)
        else:
            im.save(buf, 'PNG', optimize=True)
    data = buf.getvalue()
    return data if len(data) < os.path.getsize(path) else None


def process(task):
    """(chemin, taille, contenu réduit ou None, clé de cache) d'une image."""
    path, cache_dir = task
    limit = limit_for(path)
    with open(path, 'rb') as f:
        raw = f.read()
    key = None
    if cache_dir:
        key = f'{hashlib.sha256(raw).hexdigest()}-{limit}'
        hit = os.path.join(cache_dir, key)
        if os.path.isfile(hit):
            with open(hit, 'rb') as f:
                data = f.read()
            # Fichier vide : image déjà jugée sans gain possible
            return path, len(raw), data or None, key
    try:
        data = shrink(path, limit)
    except Exception as e:  # image illisible : publiée telle quelle
        print(f'{path}: ignorée ({e})', file=sys.stderr)
        return path, len(raw), None, None
    if cache_dir:
        with open(os.path.join(cache_dir, key), 'wb') as f:
            f.write(data or b'')
    return path, len(raw), data, key


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--cache', metavar='DOSSIER',
                        help='mémorise les images réduites entre deux lancements')
    parser.add_argument('--jobs', type=int, default=os.cpu_count() or 1,
                        help='processus en parallèle (défaut : nombre de cœurs)')
    args = parser.parse_args()

    if args.cache:
        os.makedirs(args.cache, exist_ok=True)
    paths = sorted(
        os.path.join(root, name)
        for root, _, files in os.walk(LOGO)
        for name in files if name.lower().endswith(EXTENSIONS)
    )

    before = after = count = 0
    used = set()
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        tasks = ((path, args.cache) for path in paths)
        for path, size, data, key in pool.map(process, tasks, chunksize=16):
            before += size
            used.add(key)
            if data is None:
                after += size
                continue
            after += len(data)
            count += 1
            if not args.dry_run:
                with open(path, 'wb') as f:
                    f.write(data)

    if args.cache:
        for name in os.listdir(args.cache):
            if name not in used:
                os.remove(os.path.join(args.cache, name))
    print(f'{count} image(s) réduite(s) : {before // 1024} Ko -> {after // 1024} Ko')
    return 0


if __name__ == '__main__':
    sys.exit(main())
