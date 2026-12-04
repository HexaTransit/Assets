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

Si shapes.geojson existe, seules ses lignes sont régénérées : une ligne qu'on
en a retirée n'y revient pas. --add-missing y ajoute les lignes des modes non
exclus qui n'y sont pas ; --line choisit les lignes à régénérer.

Sources des tracés (--source) :
  gtfs (défaut)   les `shapes.txt` des GTFS déclarés dans transitous.json ;
  idfm            les données ouvertes d'Île-de-France Mobilités (le GTFS
                  d'IDFM n'a pas de shapes.txt) : les voies du « réseau de
                  transport ferré » (métro, RER, train, tram, câble), et à
                  défaut les « Tracés des lignes de transport en commun » ;
  geojson:<URL>   n'importe quel GeoJSON dont les Features portent l'identifiant
                  de la ligne dans la propriété --id-property (et sa couleur
                  dans --color-property).

Pourquoi les voies plutôt que les tracés des lignes (--source idfm) : le
tracé d'une ligne y est un seul MultiLineString qui mêle, sans les
distinguer, les itinéraires des bus de remplacement et des déviations de
travaux (métro 13 par le boulevard Haussmann, boucles autour des pâtés de
maisons à Invalides et Montparnasse, métro 6 par le centre…). Le réseau
ferré ne contient que l'infrastructure, segment par segment, rattachée à sa
ligne (idrefligc) : aucun bus. Les segments pas encore en service
(date_mes future) sont écartés.
Pour une ligne absente du réseau ferré, le tracé de secours est retracé de
station en station (prune_to_stops) pour écarter ces détours ; --no-stops le
garde tel quel.

Les lignes absentes de la source gardent le tracé déjà présent dans
shapes.geojson : on peut donc compléter le fichier à la main (par exemple
avec https://geojson.io) pour les lignes qu'aucune source ne couvre.

Exemples :
  python .github/scripts/generate_line_shapes.py --network fr-idf --source idfm
  python .github/scripts/generate_line_shapes.py --network fr-star
  python .github/scripts/generate_line_shapes.py --network fr-idf --source idfm --line IDFM:C01742
"""
import argparse
import heapq
import csv
import io
import json
import math
import os
import sys
import time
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


def trafic_modes(ndir):
    """lineId -> mode de son groupe dans trafic.json (« metro », « tram »…)."""
    with open(os.path.join(ndir, 'trafic.json'), encoding='utf-8-sig') as f:
        data = json.load(f)
    modes = {}
    for company in data if isinstance(data, list) else [data]:
        for group in company.get('lines', []):
            group = group if isinstance(group, list) else [group]
            mode = _mode(group)
            for item in group:
                if isinstance(item, dict) and item.get('lineId'):
                    modes.setdefault(str(item['lineId']).strip(), mode)
    return modes


# Distance maximale entre deux stations consécutives, par mode : au-delà,
# un tronçon sans station est un tracé aberrant (métro 6 recalé sur le
# tunnel du métro 1 d'Étoile à Nation). Pas de limite pour les trains
# (sections express de plusieurs dizaines de kilomètres).
MAX_LINK_M = {'metro': 4_000, 'tram': 5_000, 'cable': 5_000}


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


IDFM_STOPS_URL = ('https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/'
                  'arrets-lignes/exports/json')


def idfm_stops(wanted):
    """lineId -> [(lon, lat)] des arrêts de chaque ligne (jeu de données
    « Arrêts et lignes associées » d'IDFM)."""
    ids = ','.join(json.dumps(i) for i in sorted(wanted))
    url = IDFM_STOPS_URL + '?' + urllib.parse.urlencode(
        {'where': f'id in ({ids})', 'select': 'id,stop_lon,stop_lat'})
    stops = defaultdict(list)
    for row in json.loads(http_get(url)):
        try:
            stops[row['id']].append((float(row['stop_lon']), float(row['stop_lat'])))
        except (KeyError, TypeError, ValueError):
            continue
    return stops


IDFM_RAIL_URL = ('https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/'
                 'traces-du-reseau-ferre-idf/exports/geojson')


def from_idfm(wanted):
    """Tracés des « Tracés des lignes de transport en commun » (avec les
    itinéraires de bus de remplacement mêlés : voir l'en-tête)."""
    # Filtré côté serveur : on ne télécharge que les lignes de trafic.json
    ids = ','.join(json.dumps(i) for i in sorted(wanted))
    url = IDFM_URL + '?' + urllib.parse.urlencode({'where': f'route_id in ({ids})'})
    return from_geojson(json.loads(http_get(url)), wanted, 'route_id', 'route_color')


def from_idfm_rail(wanted):
    """Voies du réseau ferré d'IDF (infrastructure seule), par lineId.
    Le jeu identifie les lignes sans le préfixe « IDFM: » (idrefligc)."""
    prefix = 'IDFM:'
    short = {i[len(prefix):]: i for i in wanted if i.startswith(prefix)}
    if not short:
        return {}
    ids = ','.join(json.dumps(i) for i in sorted(short))
    url = IDFM_RAIL_URL + '?' + urllib.parse.urlencode({'where': f'idrefligc in ({ids})'})
    today = time.strftime('%Y-%m-%d')
    found = {}
    for feature in json.loads(http_get(url)).get('features', []):
        props = feature.get('properties') or {}
        line_id = short.get(str(props.get('idrefligc') or ''))
        if line_id is None:
            continue
        # Segment pas encore mis en service (prolongement en travaux)
        if str(props.get('date_mes') or '')[:10] > today:
            continue
        color, lines = found.get(line_id, (None, []))
        found[line_id] = (color or _color(props.get('colourweb_hexa')),
                          lines + _lines_of(feature.get('geometry')))
    return found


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


def prune_to_stops(lines, stops, snap_m=300, join_m=25, station_m=60,
                   max_ratio=1.6, slack_m=300, max_path_m=80_000, direct_k=2,
                   max_link_m=None):
    """Retrace une ligne de station en station, pour écarter les détours
    aberrants du tracé source (recalage raté sur un tunnel voisin, voies de
    service) : en IDF, le métro 13 partait vers l'est entre Saint-Lazare et
    Miromesnil.

    Depuis chaque station, on parcourt le tracé (plus courts chemins) en
    s'arrêtant à la première station rencontrée dans chaque direction : ce
    sont ses voisines, même éloignées (sections express). Le chemin vers une
    voisine est gardé s'il est raisonnable (au plus max_ratio fois la
    distance à vol d'oiseau, ou slack_m de plus). Sinon c'est un détour : il
    est remplacé par un segment direct si les deux stations sont proches
    (l'une parmi les direct_k plus proches de l'autre), et abandonné sinon.
    Un tracé aberrant peut en effet relier deux stations lointaines sans
    croiser d'autre station : un segment direct inventerait alors une ligne
    qui n'existe pas. max_link_m écarte aussi les tronçons sans station trop
    longs pour le mode (voir MAX_LINK_M).
    Retourne des segments [[p, q], ...], ou None si rien n'est exploitable."""
    if not lines or len(stops) < 2:
        return None
    kx = 111_320 * math.cos(math.radians(stops[0][1]))
    ky = 111_320

    def dist(a, b):
        return math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * ky)

    def rnd(p):
        return (round(p[0], DECIMALS), round(p[1], DECIMALS))

    adj = defaultdict(dict)
    for line in lines:
        pts = [rnd(p) for p in line]
        for a, b in zip(pts, pts[1:]):
            if a != b:
                adj[a][b] = adj[b][a] = dist(a, b)
    nodes = list(adj)

    def grid_of(cell, items):
        grid = defaultdict(list)
        for it in items:
            grid[(int(it[0] * kx // cell), int(it[1] * ky // cell))].append(it)
        return grid

    def around(grid, cell, p):
        cx, cy = int(p[0] * kx // cell), int(p[1] * ky // cell)
        for i in (cx - 1, cx, cx + 1):
            for j in (cy - 1, cy, cy + 1):
                yield from grid.get((i, j), ())

    # Les morceaux du tracé source ne partagent pas toujours exactement
    # leurs points de jonction : on relie les points proches
    jgrid = grid_of(join_m, nodes)
    for n in nodes:
        for m in around(jgrid, join_m, n):
            if m != n and m not in adj[n]:
                w = dist(n, m)
                if w <= join_m:
                    adj[n][m] = adj[m][n] = w

    # Plusieurs arrêts par station (quais, sens) : regroupés à moins de 120 m
    groups = []
    for st in stops:
        for gr in groups:
            if dist(st, gr[0]) <= 120:
                gr[1].append(st)
                gr[0] = (sum(p[0] for p in gr[1]) / len(gr[1]),
                         sum(p[1] for p in gr[1]) / len(gr[1]))
                break
        else:
            groups.append([tuple(st), [tuple(st)]])
    stations = [gr[0] for gr in groups]

    # Nœuds de chaque station : ceux à moins de station_m (sinon le plus
    # proche à moins de snap_m)
    ngrid = grid_of(snap_m, nodes)
    station_of = {}
    station_nodes = defaultdict(list)
    for i, st in enumerate(stations):
        near = sorted((dist(st, n), n) for n in around(ngrid, snap_m, st))
        near = [x for x in near if x[0] <= snap_m]
        chosen = [n for d, n in near if d <= station_m] or [n for d, n in near[:1]]
        for n in chosen:
            if n not in station_of or dist(st, n) < dist(stations[station_of[n]], n):
                station_of[n] = i
    for n, i in station_of.items():
        station_nodes[i].append(n)
    if len(station_nodes) < 2:
        return None
    # Point d'ancrage unique par station : tous ses tronçons s'y rejoignent
    # (sinon de petits trous entre tronçons fragmentent la ligne)
    anchor = {i: min(ns, key=lambda n: dist(stations[i], n))
              for i, ns in station_nodes.items()}
    # Stations proches les unes des autres : segment direct autorisé
    close = {
        i: {j for _, j in sorted((dist(stations[i], stations[j]), j)
                                 for j in station_nodes if j != i)[:direct_k]}
        for i in station_nodes
    }

    segments = set()

    def add(a, b):
        segments.add((a, b) if a < b else (b, a))

    done = set()
    for i, starts in station_nodes.items():
        best = {n: 0.0 for n in starts}
        prev = {}
        queue = [(0.0, n) for n in starts]
        heapq.heapify(queue)
        reached = {}
        while queue:
            d, u = heapq.heappop(queue)
            if d > best.get(u, float('inf')) or d > max_path_m:
                continue
            j = station_of.get(u)
            if j is not None and j != i:
                # Première station rencontrée dans cette direction : on ne
                # va pas plus loin
                reached.setdefault(j, u)
                continue
            for v, w in adj[u].items():
                nd = d + w
                if nd < best.get(v, float('inf')):
                    best[v] = nd
                    prev[v] = u
                    heapq.heappush(queue, (nd, v))
        for j, end in reached.items():
            if frozenset((i, j)) in done:
                continue
            done.add(frozenset((i, j)))
            path = [end]
            while path[-1] in prev:
                path.append(prev[path[-1]])
            straight = dist(stations[i], stations[j])
            if max_link_m is not None and best[end] > max_link_m:
                continue  # trop long pour deux stations consécutives
            if best[end] <= max(straight * max_ratio, straight + slack_m):
                path = [anchor[j]] + path + [anchor[i]]
                for a, b in zip(path, path[1:]):
                    if a != b:
                        add(a, b)
            elif j in close[i] or i in close[j]:
                add(anchor[i], anchor[j])  # détour aberrant : segment direct
    return [list(seg) for seg in segments] or None


def _drop_redundant(paths, tol_m=15, keep_ratio=0.15):
    """Retire les morceaux qui longent un morceau plus long de la même ligne :
    le tracé source contient souvent des voies parallèles à quelques mètres
    (quais, raccords, double voie) qui ne se superposent pas exactement.
    Un morceau est gardé si plus de keep_ratio de sa longueur est à plus de
    tol_m des morceaux déjà gardés. Moitié moins de polylignes à dessiner,
    sans perdre de branche. Les bouts que le retrait d'un morceau a laissés
    en l'air sont ensuite raccordés (_stitch)."""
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
    return _stitch(kept, paths, tol_m)


def _near_point(grid, cell, x, y, skip, limit):
    """Point le plus proche de (x, y) sur les segments de la grille (hors
    morceau skip), à moins de limit, et sa distance : (d, (x, y)) ou None."""
    best = None
    for i in (int(x // cell) - 1, int(x // cell), int(x // cell) + 1):
        for j in (int(y // cell) - 1, int(y // cell), int(y // cell) + 1):
            for idx, a, b in grid.get((i, j), ()):
                if idx == skip:
                    continue
                dx, dy = b[0] - a[0], b[1] - a[1]
                n = dx * dx + dy * dy
                t = 0 if n == 0 else max(0.0, min(1.0, ((x - a[0]) * dx + (y - a[1]) * dy) / n))
                d = math.hypot(x - a[0] - t * dx, y - a[1] - t * dy)
                if d <= limit and (best is None or d < best[0]):
                    best = (d, (a[0] + t * dx, a[1] + t * dy))
    return best


def _stitch(kept, paths, join_m, snap_m=80):
    """Raccorde les bouts laissés en l'air par _drop_redundant. Un bout qui
    touchait (à join_m près) un autre morceau avant le retrait des morceaux
    redondants, et qui ne touche plus rien, est prolongé jusqu'au point le
    plus proche des autres morceaux gardés, à snap_m au plus : le morceau
    retiré faisait la jonction (là où les deux sens se séparent). Un bout
    qui ne touchait rien est un terminus : il reste tel quel."""
    if not kept:
        return kept
    kx = 111_320 * math.cos(math.radians(paths[0][0][1]))
    ky = 111_320
    cell = snap_m

    def index(items):
        grid = defaultdict(list)
        for idx, path in enumerate(items):
            pts = [(p[0] * kx, p[1] * ky) for p in path]
            for a, b in zip(pts, pts[1:]):
                for i in range(int(min(a[0], b[0]) // cell), int(max(a[0], b[0]) // cell) + 1):
                    for j in range(int(min(a[1], b[1]) // cell), int(max(a[1], b[1]) // cell) + 1):
                        grid[(i, j)].append((idx, a, b))
        return grid

    before, after = index(paths), index(kept)
    origin = {id(p): i for i, p in enumerate(paths)}
    out = [list(p) for p in kept]
    for idx, path in enumerate(kept):
        for at_start in (True, False):
            p = path[0] if at_start else path[-1]
            x, y = p[0] * kx, p[1] * ky
            if _near_point(after, cell, x, y, idx, 1):
                continue  # raccordé
            if not _near_point(before, cell, x, y, origin.get(id(path)), join_m):
                continue  # terminus
            hit = _near_point(after, cell, x, y, idx, snap_m)
            if hit is None:
                continue
            q = [round(hit[1][0] / kx, DECIMALS), round(hit[1][1] / ky, DECIMALS)]
            if q != p:
                out[idx].insert(0, q) if at_start else out[idx].append(q)
    return out


def _cover(routes, tol_m=15, min_run=3):
    """Réunit les itinéraires d'une ligne (shapes d'un GTFS : chacun d'un
    seul tenant) : le plus long est gardé entier, et des suivants seulement
    les passages à plus de tol_m du tracé déjà gardé (rue à sens unique,
    branche, terminus), d'au moins min_run points (~10 m chacun), accrochés à
    leurs deux bouts au point le plus proche du tracé gardé.

    Sans cela, les deux sens d'une ligne, sur des voies parallèles à quelques
    mètres, se relaient morceau par morceau (39 morceaux pour le TEOR T2 à
    Rouen) : autant de raccords où l'app, qui place les lignes côte à côte,
    décale la ligne d'un cran."""
    routes = [r for r in routes if len(r) >= 2]
    if not routes:
        return routes
    kx = 111_320 * math.cos(math.radians(routes[0][0][1]))
    ky = 111_320

    def xy(p):
        return p[0] * kx, p[1] * ky

    def lonlat(q):
        return [round(q[0] / kx, DECIMALS), round(q[1] / ky, DECIMALS)]

    def length(route):
        pts = [xy(p) for p in route]
        return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))

    def samples(route):
        """Points tous les ~10 m le long de l'itinéraire."""
        out = []
        for a, b in zip(route, route[1:]):
            (ax, ay), (bx, by) = xy(a), xy(b)
            n = max(1, int(math.hypot(bx - ax, by - ay) // 10))
            out += [(ax + (bx - ax) * k / n, ay + (by - ay) * k / n) for k in range(n)]
        return out + [xy(route[-1])]

    cell = tol_m * 2
    grid = defaultdict(list)

    def add(path):
        pts = [xy(p) for p in path]
        for a, b in zip(pts, pts[1:]):
            for i in range(int(min(a[0], b[0]) // cell) - 1, int(max(a[0], b[0]) // cell) + 2):
                for j in range(int(min(a[1], b[1]) // cell) - 1, int(max(a[1], b[1]) // cell) + 2):
                    grid[(i, j)].append((a, b))

    def nearest(x, y):
        best, out = tol_m, None
        for a, b in grid.get((int(x // cell), int(y // cell)), ()):
            dx, dy = b[0] - a[0], b[1] - a[1]
            n = dx * dx + dy * dy
            t = 0 if n == 0 else max(0.0, min(1.0, ((x - a[0]) * dx + (y - a[1]) * dy) / n))
            d = math.hypot(x - a[0] - t * dx, y - a[1] - t * dy)
            if d <= best:
                best, out = d, (a[0] + t * dx, a[1] + t * dy)
        return out

    kept = []
    for route in sorted(routes, key=length, reverse=True):
        if not kept:
            kept.append([list(p) for p in route])
            add(route)
            continue
        pts = samples(route)
        snap = [nearest(x, y) for x, y in pts]  # None : loin du tracé gardé
        pieces = []
        i = 0
        while i < len(pts):
            if snap[i] is not None:
                i += 1
                continue
            j = i
            while j + 1 < len(pts) and snap[j + 1] is None:
                j += 1
            if j - i + 1 >= min_run:
                run = ([snap[i - 1]] if i else []) + pts[i:j + 1] +                       ([snap[j + 1]] if j + 1 < len(pts) else [])
                piece = []
                for q in run:
                    p = lonlat(q)
                    if not piece or piece[-1] != p:
                        piece.append(p)
                if len(piece) >= 2:
                    pieces.append(piece)
            i = j + 1
        for piece in pieces:
            kept.append(piece)
            add(piece)
    return kept


def clean(lines, routes=False):
    """Dédoublonne, recolle, simplifie et arrondit les polylignes d'une
    ligne, puis retire les morceaux redondants. routes : les polylignes sont
    des itinéraires entiers (shapes d'un GTFS), réunis d'abord par _cover ;
    sinon des tronçons (voies du réseau ferré d'IDF)."""
    if routes:
        lines = _cover(lines)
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
    parser.add_argument('--no-stops', action='store_true',
                        help='ne pas retracer les lignes de station en station')
    parser.add_argument('--skip-mode', action='append',
                        help='mode non tracé (répétable, défaut : bus ; "none" pour tout tracer)')
    parser.add_argument('--add-missing', action='store_true',
                        help='tracer aussi les lignes de trafic.json absentes de shapes.geojson')
    args = parser.parse_args()

    ndir = network_dir(args.network)
    skip = set(args.skip_mode or ['bus']) - {'none'}
    lines = trafic_lines(ndir)          # toutes les lignes, dans l'ordre de trafic.json
    drawable = trafic_lines(ndir, skip)  # hors modes exclus
    modes = trafic_modes(ndir)

    # Les tracés existants sont conservés pour les lignes non trouvées
    out_path = os.path.join(ndir, 'shapes.geojson')
    existing = {}
    if os.path.isfile(out_path):
        with open(out_path, encoding='utf-8') as f:
            for feat in json.load(f).get('features', []):
                existing[feat['properties']['lineId']] = feat

    # Lignes à tracer : celles déjà dans shapes.geojson (le choix de qui l'a
    # rempli : une ligne retirée n'est pas remise), plus, avec --add-missing
    # ou sans shapes.geojson, celles des modes non exclus.
    if args.line:
        wanted = set(args.line)
        unknown = wanted - set(lines)
        if unknown:
            sys.exit(f'lignes absentes de trafic.json : {sorted(unknown)}')
    else:
        wanted = {i for i in lines if i in existing}
        if args.add_missing or not existing:
            wanted |= set(drawable)

    print(f'{args.network} : {len(wanted)} ligne(s), source {args.source}', file=sys.stderr)
    stops = {}
    if args.source == 'idfm':
        rail = from_idfm_rail(wanted)
        # Couleurs (et secours) : les tracés des lignes
        traces = from_idfm(wanted)
        found = {}
        for line_id in wanted:
            if line_id in rail:
                color = (traces.get(line_id) or (None,))[0] or rail[line_id][0]
                found[line_id] = (color, rail[line_id][1])
            elif line_id in traces:
                found[line_id] = traces[line_id]
        fallback = set(traces) - set(rail)
        print(f'  réseau ferré : {len(rail)} ligne(s) ; tracés de secours : {len(fallback)}',
              file=sys.stderr)
        if not args.no_stops and fallback:
            stops = idfm_stops(fallback)
    elif args.source == 'gtfs':
        found = from_gtfs(ndir, wanted)
    elif args.source.startswith('geojson:'):
        data = json.loads(http_get(args.source[len('geojson:'):]))
        found = from_geojson(data, wanted, args.id_property, args.color_property)
    else:
        sys.exit(f'source inconnue : {args.source}')

    features, missing = [], []
    for line_id, name in lines.items():
        if line_id in wanted and line_id in found:
            color, geom = found[line_id]
            props = {'lineId': line_id, 'name': name}
            old_color = existing.get(line_id, {}).get('properties', {}).get('color')
            if color or old_color:
                props['color'] = color or old_color
            if stops.get(line_id):
                geom = prune_to_stops(geom, stops[line_id],
                                      max_link_m=MAX_LINK_M.get(modes.get(line_id))) or geom
            features.append({'type': 'Feature', 'properties': props,
                             'geometry': {'type': 'MultiLineString', 'coordinates': clean(geom, routes=args.source == 'gtfs')}})
        elif line_id in existing:
            features.append(existing[line_id])
        elif line_id in wanted:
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
