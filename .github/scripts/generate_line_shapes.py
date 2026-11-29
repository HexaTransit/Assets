#!/usr/bin/env python3
"""Génère le tracé des lignes d'un réseau (`logo/<pays>/<réseau>/shapes.geojson`),
affiché sur la carte de l'info trafic de l'app.

Le fichier est une FeatureCollection GeoJSON avec une Feature par ligne :

    {"type": "Feature",
     "properties": {"lineId": "IDFM:C01742", "name": "RER A", "color": "#FF1400"},
     "geometry": {"type": "MultiLineString", "coordinates": [[[lon, lat], …], …]}}

`lineId` est le `lineId` de la ligne dans trafic.json. Seules les lignes de
trafic.json sont tracées, sauf celles des modes exclus (--skip-mode, les bus
par défaut : trop nombreux, ils noieraient la carte). Le mode d'une ligne est
celui de l'icône de son groupe (`assets/icons/transportMode/<mode>_white.png`).

Sources des tracés (--source) :
  gtfs (défaut)   les `shapes.txt` des GTFS déclarés dans transitous.json ;
  idfm            le jeu de données ouvert « Tracés des lignes de transport
                  en commun » d'Île-de-France Mobilités (le GTFS d'IDFM n'a
                  pas de shapes.txt) ;
  geojson:<URL>   n'importe quel GeoJSON dont les Features portent l'identifiant
                  de la ligne dans la propriété --id-property (et sa couleur
                  dans --color-property).

Les lignes absentes de la source gardent le tracé déjà présent dans
shapes.geojson : on peut donc compléter le fichier à la main (par exemple
avec https://geojson.io) pour les lignes qu'aucune source ne couvre.

Exemples :
  python .github/scripts/generate_line_shapes.py --network fr-idf --source idfm
  python .github/scripts/generate_line_shapes.py --network fr-star
  python .github/scripts/generate_line_shapes.py --network fr-idf --source idfm --line IDFM:C01742
"""
import argparse
import csv
import io
import json
import math
import os
import sys
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict

sys.path.insert(0, os.path.dirname(__file__))
from check_transitous_routes import HEADERS, load_feed_urls  # noqa: E402

IDFM_URL = ('https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/'
            'traces-des-lignes-de-transport-en-commun-idfm/exports/geojson')
LOGO = os.path.join(os.path.dirname(__file__), '..', '..', 'logo')

# Simplification (Douglas-Peucker) : ~10 m, invisible à l'échelle d'une ligne,
# et coordonnées à 5 décimales (~1 m) pour garder un fichier léger.
TOLERANCE_M = 10
DECIMALS = 5


def http_get(url, timeout=300):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


# ---------------------------------------------------------------------------
# Réseau
# ---------------------------------------------------------------------------

def network_dir(network):
    country, _, folder = network.partition('-')
    path = os.path.normpath(os.path.join(LOGO, country, folder))
    if not os.path.isdir(path):
        sys.exit(f'{network}: dossier {path} introuvable')
    return path


def _mode(group):
    """Mode d'un groupe de trafic.json, d'après son icône (« bus »…)."""
    for item in group:
        if isinstance(item, dict) and item.get('transportLogo'):
            return os.path.basename(str(item['transportLogo'])).split('_')[0].split('.')[0]
    return ''


def trafic_lines(ndir, skip_modes=()):
    """lineId -> nom de ligne, dans l'ordre de trafic.json, hors modes
    exclus."""
    with open(os.path.join(ndir, 'trafic.json'), encoding='utf-8-sig') as f:
        data = json.load(f)
    lines = {}
    for company in data if isinstance(data, list) else [data]:
        for group in company.get('lines', []):
            group = group if isinstance(group, list) else [group]
            if _mode(group) in skip_modes:
                continue
            for item in group:
                line_id = str(item.get('lineId') or '').strip() if isinstance(item, dict) else ''
                if line_id:
                    lines.setdefault(line_id, str(item.get('lineName') or ''))
    return lines


# ---------------------------------------------------------------------------
# Sources
# ---------------------------------------------------------------------------

def _color(value):
    value = str(value or '').strip().lstrip('#')
    return f'#{value.upper()}' if len(value) == 6 else None


def _lines_of(geometry):
    if not geometry:
        return []
    if geometry['type'] == 'LineString':
        return [geometry['coordinates']]
    if geometry['type'] == 'MultiLineString':
        return geometry['coordinates']
    if geometry['type'] == 'GeometryCollection':
        return [l for g in geometry['geometries'] for l in _lines_of(g)]
    return []


def from_geojson(data, wanted, id_prop, color_prop):
    """lineId -> (couleur, [polylignes]) depuis un GeoJSON."""
    found = {}
    for feature in data.get('features', []):
        props = feature.get('properties') or {}
        line_id = str(props.get(id_prop) or '')
        if line_id not in wanted:
            continue
        color, lines = found.get(line_id, (None, []))
        found[line_id] = (color or _color(props.get(color_prop)),
                          lines + _lines_of(feature.get('geometry')))
    return found


def from_idfm(wanted):
    # Filtré côté serveur : on ne télécharge que les lignes de trafic.json
    ids = ','.join(json.dumps(i) for i in sorted(wanted))
    url = IDFM_URL + '?' + urllib.parse.urlencode({'where': f'route_id in ({ids})'})
    return from_geojson(json.loads(http_get(url)), wanted, 'route_id', 'route_color')


def _read_csv(z, name):
    path = next((n for n in z.namelist() if n.endswith(name)), None)
    if not path:
        return None
    with z.open(path) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding='utf-8-sig', errors='replace'))


def from_gtfs(ndir, wanted):
    """Tracés des shapes.txt des flux Transitous du réseau. Une ligne prend
    toutes les shapes distinctes de ses trips."""
    cfg = os.path.join(ndir, 'transitous.json')
    if not os.path.isfile(cfg):
        sys.exit(f'{cfg}: manquant (nécessaire à --source gtfs)')
    with open(cfg, encoding='utf-8') as f:
        feeds = json.load(f).get('feeds', [])
    urls = load_feed_urls({f.split('-', 1)[0] for f in feeds}, 120)
    found = {}
    for feed in feeds:
        if feed not in urls:
            print(f'  {feed}: flux inconnu de Transitous', file=sys.stderr)
            continue
        print(f'  téléchargement de {feed}…', file=sys.stderr)
        z = zipfile.ZipFile(io.BytesIO(http_get(urls[feed])))
        colors = {r['route_id']: _color(r.get('route_color'))
                  for r in _read_csv(z, 'routes.txt') or [] if r['route_id'] in wanted}
        shape_ids = defaultdict(set)
        for trip in _read_csv(z, 'trips.txt') or []:
            if trip['route_id'] in wanted and trip.get('shape_id'):
                shape_ids[trip['route_id']].add(trip['shape_id'])
        needed = set().union(*shape_ids.values()) if shape_ids else set()
        points = defaultdict(list)
        rows = _read_csv(z, 'shapes.txt')
        if rows is None:
            print(f'  {feed}: pas de shapes.txt', file=sys.stderr)
            continue
        for row in rows:
            if row['shape_id'] in needed:
                points[row['shape_id']].append((int(row['shape_pt_sequence']),
                                                float(row['shape_pt_lon']),
                                                float(row['shape_pt_lat'])))
        for route_id, ids in shape_ids.items():
            lines = [[[lon, lat] for _, lon, lat in sorted(points[s])]
                     for s in sorted(ids) if points[s]]
            if lines:
                found[route_id] = (colors.get(route_id), lines)
    return found


# ---------------------------------------------------------------------------
# Géométrie
# ---------------------------------------------------------------------------

def _simplify(points, tol):
    """Douglas-Peucker (itératif) en coordonnées projetées localement."""
    if len(points) < 3:
        return points
    lat0 = math.radians(points[0][1])
    k = 111_320  # mètres par degré
    xy = [(p[0] * k * math.cos(lat0), p[1] * k) for p in points]
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = xy[a], xy[b]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy)
        best, idx = 0.0, -1
        for i in range(a + 1, b):
            px, py = xy[i]
            d = (abs(dy * px - dx * py + bx * ay - by * ax) / norm if norm
                 else math.hypot(px - ax, py - ay))
            if d > best:
                best, idx = d, i
        if best > tol:
            keep[idx] = True
            stack += [(a, idx), (idx, b)]
    return [p for p, k_ in zip(points, keep) if k_]


def _chains(lines):
    """Réseau de segments d'une ligne, sans doublons : les variantes d'une
    même ligne (sens, missions, branches) se superposent en grande partie.
    Les segments sont ensuite recollés en polylignes aussi longues que
    possible, coupées aux bifurcations."""
    adj = defaultdict(set)
    for line in lines:
        pts = [(round(p[0], DECIMALS), round(p[1], DECIMALS)) for p in line]
        for a, b in zip(pts, pts[1:]):
            if a != b:
                adj[a].add(b)
                adj[b].add(a)
    used = set()

    def walk(start, nxt):
        path = [start, nxt]
        used.add(frozenset((start, nxt)))
        prev, cur = start, nxt
        while len(adj[cur]) == 2:
            follow = next(n for n in adj[cur] if n != prev)
            edge = frozenset((cur, follow))
            if edge in used:
                break
            used.add(edge)
            path.append(follow)
            prev, cur = cur, follow
        return path

    chains = []
    # Depuis les extrémités et bifurcations (ordre stable), puis les boucles
    nodes = sorted(adj)
    for node in [n for n in nodes if len(adj[n]) != 2] + nodes:
        for nxt in sorted(adj[node]):
            if frozenset((node, nxt)) not in used:
                chains.append(walk(node, nxt))
    return _join(chains)


def _join(chains):
    """Recolle deux à deux, à chaque bifurcation, les morceaux qui se
    prolongent le plus en ligne droite : moins de polylignes à dessiner."""
    chains = [list(c) for c in chains]
    alive = set(range(len(chains)))
    changed = True
    while changed:
        changed = False
        ends = defaultdict(list)  # nœud -> [(morceau, au début ?)]
        for i in sorted(alive):
            c = chains[i]
            if c[0] == c[-1]:
                continue  # boucle fermée
            ends[c[0]].append((i, True))
            ends[c[-1]].append((i, False))
        taken = set()
        for node in sorted(ends):
            free = [(i, start) for i, start in ends[node] if i not in taken]
            while len(free) >= 2:
                def direction(i, start):
                    c = chains[i]
                    q = c[1] if start else c[-2]
                    d = (q[0] - node[0], q[1] - node[1])
                    n = math.hypot(*d) or 1
                    return d[0] / n, d[1] / n
                # Paire la plus « droite » : directions les plus opposées
                best = min(((a, b) for x, a in enumerate(free) for b in free[x + 1:]
                            if a[0] != b[0]),
                           key=lambda ab: sum(u * v for u, v in zip(direction(*ab[0]),
                                                                    direction(*ab[1]))),
                           default=None)
                if best is None:
                    break
                (i, i_start), (j, j_start) = best
                a = chains[i] if not i_start else chains[i][::-1]  # finit au nœud
                b = chains[j] if j_start else chains[j][::-1]      # part du nœud
                chains[i] = a + b[1:]
                alive.discard(j)
                taken.update((i, j))
                free = [f for f in free if f[0] not in (i, j)]
                changed = True
    return [chains[i] for i in sorted(alive)]


def _drop_redundant(paths, tol_m=15, keep_ratio=0.15):
    """Retire les morceaux qui longent un morceau plus long de la même ligne :
    le tracé source contient souvent des voies parallèles à quelques mètres
    (quais, raccords, double voie) qui ne se superposent pas exactement.
    Un morceau est gardé si plus de keep_ratio de sa longueur est à plus de
    tol_m des morceaux déjà gardés. Moitié moins de polylignes à dessiner,
    sans perdre de branche."""
    if not paths:
        return paths
    kx = 111_320 * math.cos(math.radians(paths[0][0][1]))
    ky = 111_320

    def xy(p):
        return p[0] * kx, p[1] * ky

    cell = tol_m * 2
    grid = defaultdict(list)  # case -> segments gardés qui la touchent

    def add(path):
        pts = [xy(p) for p in path]
        for a, b in zip(pts, pts[1:]):
            for i in range(int(min(a[0], b[0]) // cell) - 1, int(max(a[0], b[0]) // cell) + 2):
                for j in range(int(min(a[1], b[1]) // cell) - 1, int(max(a[1], b[1]) // cell) + 2):
                    grid[(i, j)].append((a, b))

    def near(x, y):
        for a, b in grid.get((int(x // cell), int(y // cell)), ()):
            dx, dy = b[0] - a[0], b[1] - a[1]
            n = dx * dx + dy * dy
            t = 0 if n == 0 else max(0.0, min(1.0, ((x - a[0]) * dx + (y - a[1]) * dy) / n))
            if math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) <= tol_m:
                return True
        return False

    def samples(path):
        """Points tous les ~10 m le long du morceau."""
        out = []
        for a, b in zip(path, path[1:]):
            (ax, ay), (bx, by) = xy(a), xy(b)
            n = max(1, int(math.hypot(bx - ax, by - ay) // 10))
            out += [(ax + (bx - ax) * k / n, ay + (by - ay) * k / n) for k in range(n)]
        return out + [xy(path[-1])]

    kept = []
    for path in sorted(paths, key=lambda p: len(samples(p)), reverse=True):
        pts = samples(path)
        far = sum(1 for x, y in pts if not near(x, y))
        if not kept or far / len(pts) > keep_ratio:
            kept.append(path)
            add(path)
    return kept


def clean(lines):
    """Dédoublonne, recolle, simplifie et arrondit les polylignes d'une
    ligne, puis retire les morceaux redondants."""
    out = []
    for chain in _chains(lines):
        pts = _simplify([list(p) for p in chain], TOLERANCE_M)
        if len(pts) >= 2:
            out.append(pts)
    return _drop_redundant(out)


# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--network', required=True, help='réseau, ex. fr-idf')
    parser.add_argument('--source', default='gtfs', help='gtfs, idfm ou geojson:<URL>')
    parser.add_argument('--id-property', default='route_id')
    parser.add_argument('--color-property', default='route_color')
    parser.add_argument('--line', action='append', help='ne régénère que cette ligne (répétable)')
    parser.add_argument('--skip-mode', action='append',
                        help='mode non tracé (répétable, défaut : bus ; "none" pour tout tracer)')
    args = parser.parse_args()

    ndir = network_dir(args.network)
    skip = set(args.skip_mode or ['bus']) - {'none'}
    lines = trafic_lines(ndir, skip)
    wanted = set(args.line or lines)
    unknown = wanted - set(lines)
    if unknown:
        sys.exit(f'lignes absentes de trafic.json (ou d’un mode exclu) : {sorted(unknown)}')

    print(f'{args.network} : {len(wanted)} ligne(s), source {args.source}', file=sys.stderr)
    if args.source == 'idfm':
        found = from_idfm(wanted)
    elif args.source == 'gtfs':
        found = from_gtfs(ndir, wanted)
    elif args.source.startswith('geojson:'):
        data = json.loads(http_get(args.source[len('geojson:'):]))
        found = from_geojson(data, wanted, args.id_property, args.color_property)
    else:
        sys.exit(f'source inconnue : {args.source}')

    # Les tracés existants sont conservés pour les lignes non trouvées
    out_path = os.path.join(ndir, 'shapes.geojson')
    existing = {}
    if os.path.isfile(out_path):
        with open(out_path, encoding='utf-8') as f:
            for feat in json.load(f).get('features', []):
                existing[feat['properties']['lineId']] = feat

    features, missing = [], []
    for line_id, name in lines.items():
        if line_id in found:
            color, geom = found[line_id]
            props = {'lineId': line_id, 'name': name}
            old_color = existing.get(line_id, {}).get('properties', {}).get('color')
            if color or old_color:
                props['color'] = color or old_color
            features.append({'type': 'Feature', 'properties': props,
                             'geometry': {'type': 'MultiLineString', 'coordinates': clean(geom)}})
        elif line_id in existing:
            features.append(existing[line_id])
        else:
            missing.append(f'{line_id} ({name})')

    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
        # Une Feature par ligne : diff lisible dans les PR
        f.write('{"type": "FeatureCollection", "features": [\n')
        f.write(',\n'.join(json.dumps(feat, ensure_ascii=False, separators=(',', ':'))
                           for feat in features))
        f.write('\n]}\n')

    size = os.path.getsize(out_path) / 1024
    print(f'{out_path} : {len(features)} ligne(s), {size:.0f} Ko', file=sys.stderr)
    if missing:
        print(f'{len(missing)} ligne(s) sans tracé :', file=sys.stderr)
        for m in missing:
            print(f'  - {m}', file=sys.stderr)


if __name__ == '__main__':
    main()
