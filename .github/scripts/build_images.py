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
"""
import argparse
import io
import os
import sys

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


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()

    before = after = count = 0
    for root, _, files in os.walk(LOGO):
        for name in sorted(files):
            if not name.lower().endswith(EXTENSIONS):
                continue
            path = os.path.join(root, name)
            size = os.path.getsize(path)
            before += size
            try:
                data = shrink(path, limit_for(path))
            except Exception as e:  # image illisible : publiée telle quelle
                print(f'{path}: ignorée ({e})', file=sys.stderr)
                data = None
            if data is None:
                after += size
                continue
            after += len(data)
            count += 1
            if not args.dry_run:
                with open(path, 'wb') as f:
                    f.write(data)
    print(f'{count} image(s) réduite(s) : {before // 1024} Ko -> {after // 1024} Ko')
    return 0


if __name__ == '__main__':
    sys.exit(main())
