#!/usr/bin/env python3
"""Génère logo/<pays>/shape.svg : le contour d'un pays, utilisé par l'app
(choix du pays de l'info trafic, rempli par le drapeau).

Source : Natural Earth 1:50m (domaine public), https://www.naturalearthdata.com

  python .github/scripts/generate_country_shape.py fr FRA --bbox -6 41 10 52
  python .github/scripts/generate_country_shape.py de DEU

  <pays>  dossier du pays (logo/<pays>/)
  <A3>    code ISO 3166-1 alpha-3 du pays dans Natural Earth (ADM0_A3)
  --bbox  garde seulement les terres dans « lon_min lat_min lon_max lat_max »
          (ex. la France métropolitaine, sans les territoires d'outre-mer)

Le SVG produit ne contient qu'un <path> (commandes M, L, Z), dans une
viewBox dont le plus grand côté mesure 1000.
"""
import argparse
import json
import math
import os
import urllib.request

SOURCE = ('https://raw.githubusercontent.com/nvkelso/natural-earth-vector/'
          'master/geojson/ne_50m_admin_0_countries.geojson')
SIZE = 1000
TOLERANCE = 1.2  # simplification, en unités de la viewBox


def load_countries(cache):
    if cache and os.path.isfile(cache):
        with open(cache, encoding='utf-8') as f:
            return json.load(f)
    with urllib.request.urlopen(SOURCE) as r:
        data = json.load(r)
    if cache:
        with open(cache, 'w', encoding='utf-8') as f:
            json.dump(data, f)
    return data


def polygons_of(feature):
    geom = feature['geometry']
    if geom['type'] == 'Polygon':
        return [geom['coordinates']]
    return geom['coordinates']


def in_bbox(ring, bbox):
    if not bbox:
        return True
    lon = sum(p[0] for p in ring) / len(ring)
    lat = sum(p[1] for p in ring) / len(ring)
    return bbox[0] <= lon <= bbox[2] and bbox[1] <= lat <= bbox[3]


def simplify(points, tolerance):
    """Douglas-Peucker."""
    if len(points) < 3:
        return points

    def dist(p, a, b):
        if a == b:
            return math.dist(p, a)
        (x, y), (x1, y1), (x2, y2) = p, a, b
        return abs((y2 - y1) * x - (x2 - x1) * y + x2 * y1 - y2 * x1) / math.dist(a, b)

    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        best, index = 0.0, None
        for k in range(i + 1, j):
            d = dist(points[k], points[i], points[j])
            if d > best:
                best, index = d, k
        if index is not None and best > tolerance:
            keep[index] = True
            stack += [(i, index), (index, j)]
    return [p for p, k in zip(points, keep) if k]


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('country')
    parser.add_argument('a3')
    parser.add_argument('--bbox', nargs=4, type=float)
    parser.add_argument('--cache', help='fichier local de la source (évite de la retélécharger)')
    args = parser.parse_args()

    data = load_countries(args.cache)
    feature = next(f for f in data['features']
                   if f['properties'].get('ADM0_A3') == args.a3)
    rings = [poly[0] for poly in polygons_of(feature) if in_bbox(poly[0], args.bbox)]
    if not rings:
        raise SystemExit('aucune terre dans la zone demandée')

    # Projection équirectangulaire, corrigée à la latitude moyenne
    lats = [p[1] for r in rings for p in r]
    k = math.cos(math.radians((min(lats) + max(lats)) / 2))
    proj = [[(lon * k, -lat) for lon, lat in r] for r in rings]
    xs = [x for r in proj for x, _ in r]
    ys = [y for r in proj for _, y in r]
    scale = SIZE / max(max(xs) - min(xs), max(ys) - min(ys))
    proj = [[((x - min(xs)) * scale, (y - min(ys)) * scale) for x, y in r] for r in proj]
    width = round((max(xs) - min(xs)) * scale)
    height = round((max(ys) - min(ys)) * scale)

    parts = []
    for ring in proj:
        ring = simplify(ring, TOLERANCE)
        # Îles minuscules à cette échelle : ignorées
        if len(ring) < 4:
            continue
        parts.append('M' + 'L'.join(f'{x:.1f} {y:.1f}' for x, y in ring) + 'Z')

    out = os.path.join('logo', args.country, 'shape.svg')
    with open(out, 'w', encoding='utf-8', newline='\n') as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}">\n'
                f'  <!-- Natural Earth 1:50m (domaine public) -->\n'
                f'  <path d="{"".join(parts)}"/>\n'
                f'</svg>\n')
    print(f'{out} : {len(parts)} contour(s), {sum(p.count("L") + 1 for p in parts)} points, '
          f'{width}x{height}')


if __name__ == '__main__':
    main()
