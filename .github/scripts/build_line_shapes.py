#!/usr/bin/env python3
"""Construit, pour chaque tracé déclaré dans un trafic.json (`shapes`,
voir generate_line_shapes.py), sa version compacte publiée pour l'app :
`<nom>.min.json` à côté de `<nom>.geojson`. Lancé au déploiement ; le
fichier construit n'est pas versionné.

Format (≈ 4 fois plus léger que le GeoJSON, et rapide à lire sur mobile) :

    {"v": 2, "lines": [
      {"id": "IDFM:C01742", "name": "RER A", "color": "FF1400",
       "paths": ["<polyligne encodée>", …],
       "slots": ["<valeurs encodées>", …]}
    ]}

Les polylignes suivent l'algorithme « Encoded Polyline » de Google
(précision 5, soit ~1 m), que l'app sait déjà lire.

`slots` (v2) : lignes côte à côte. Là où plusieurs lignes empruntent le même
couloir (RER A et B entre Châtelet et Gare du Nord, métros 1 et 14…), elles
seraient dessinées l'une sur l'autre. Chaque point de `paths[i]` reçoit dans
`slots[i]` sa position dans le couloir, en largeurs de ligne, à gauche (+) ou
à droite (−) dans le sens du tracé : 0 hors couloir partagé ; −0,5 et +0,5
pour deux lignes ; −1, 0, +1 pour trois… L'app décale chaque point d'autant
de largeurs de ligne à l'écran (en pixels : l'écart reste lisible à tous les
zooms). Valeurs en dixièmes, encodées comme une polyligne à une dimension
(différences successives). Voir `bundle_slots` ; le serveur HexaTransit
applique le même algorithme aux tracés de Transitous (src/proxy/shapes.ts).
Une app qui ne connaît pas `slots` l'ignore et dessine les tracés à plat.

trafic.php publie le .min.json à la place du .geojson quand il existe.
"""
import json
import math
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


def encode_values(values):
    """[0.5, 0.5, 0.3, …] -> chaîne encodée (dixièmes, différences successives)."""
    out, prev = [], 0
    for v in values:
        iv = round(v * 10)
        out.append(_encode_value(iv - prev))
        prev = iv
    return ''.join(out)


# ---- Lignes côte à côte -------------------------------------------------------------
# Même algorithme que `bundleSlots` du serveur HexaTransit (src/proxy/shapes.ts) :
# garder les deux en phase.

STEP_M = 15.0        # échantillonnage des tracés
RADIUS_M = 50.0      # deux lignes à moins de cette distance partagent un couloir (voies d'une même gare comprises)
PARALLEL = 0.9       # … si elles vont dans la même direction (|cos| ≥ 0,9)
STICKY = 0.25        # préférence pour l'axe déjà suivi (distance² comptée au quart)
SAME_M = 25.0        # variante d'une ligne à moins de cette distance d'une autre : un seul trait
SMOOTH = 4           # lissage : moyenne glissante sur ±4 échantillons, deux fois
SLOT_M = 20.0        # poids d'une largeur de ligne pour la simplification
TOLERANCE_M = 4.0    # tolérance de la simplification (position et décalage)
EARTH_M = 111320.0


def _resample(xy, step):
    """Points tous les [step] mètres le long de [xy] (premier et dernier gardés)."""
    out = [xy[0]]
    carry = 0.0
    for (ax, ay), (bx, by) in zip(xy, xy[1:]):
        seg = math.hypot(bx - ax, by - ay)
        if seg == 0:
            continue
        d = step - carry
        while d < seg:
            t = d / seg
            out.append((ax + (bx - ax) * t, ay + (by - ay) * t))
            d += step
        carry = seg - (d - step)
    if out[-1] != xy[-1]:
        out.append(xy[-1])
    return out


def _directions(xy):
    dirs = []
    for i in range(len(xy)):
        ax, ay = xy[max(i - 1, 0)]
        bx, by = xy[min(i + 1, len(xy) - 1)]
        n = math.hypot(bx - ax, by - ay) or 1.0
        dirs.append(((bx - ax) / n, (by - ay) / n))
    return dirs


def _smooth(values, k):
    if len(values) < 3:
        return values
    out = []
    for i in range(len(values)):
        lo, hi = max(0, i - k), min(len(values), i + k + 1)
        out.append(sum(values[lo:hi]) / (hi - lo))
    return out


def _simplify3(pts, tol):
    """Douglas-Peucker sur (x, y, z) : z = décalage × SLOT_M, pour garder
    les points où les lignes s'écartent ou se rejoignent."""
    if len(pts) <= 2:
        return list(range(len(pts)))
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        first, last = stack.pop()
        a, b = pts[first], pts[last]
        ab = [b[j] - a[j] for j in range(3)]
        len2 = sum(c * c for c in ab)
        best, index = 0.0, -1
        for i in range(first + 1, last):
            p = pts[i]
            ap = [p[j] - a[j] for j in range(3)]
            t = 0.0 if len2 == 0 else max(0.0, min(1.0, sum(ap[j] * ab[j] for j in range(3)) / len2))
            d = sum((ap[j] - t * ab[j]) ** 2 for j in range(3))
            if d > best:
                best, index = d, i
        if index >= 0 and best > tol * tol:
            keep[index] = True
            stack += [(first, index), (index, last)]
    return [i for i, k in enumerate(keep) if k]


def _cell(x, y):
    return (math.floor(x / RADIUS_M), math.floor(y / RADIUS_M))


def _dedupe(paths):
    """Variantes d'une même ligne réunies : les tracés (rééchantillonnés) du
    plus long au plus court, chacun réduit à ses parties que les précédents
    ne couvrent pas déjà (à moins de SAME_M, dans un sens ou dans l'autre)."""
    kept, grid, r2 = [], {}, SAME_M * SAME_M
    for xy in sorted(paths, key=len, reverse=True):
        dirs = _directions(xy)
        covered = []
        for (x, y), (dx, dy) in zip(xy, dirs):
            cx, cy = _cell(x, y)
            hit = False
            for gx in (cx - 1, cx, cx + 1):
                for gy in (cy - 1, cy, cy + 1):
                    for mx, my, mdx, mdy in grid.get((gx, gy), ()):
                        if (mx - x) ** 2 + (my - y) ** 2 <= r2 and abs(mdx * dx + mdy * dy) >= PARALLEL:
                            hit = True
                            break
                    if hit:
                        break
                if hit:
                    break
            covered.append(hit)
        # Parties libres, prolongées d'un point de chaque côté pour rester reliées ;
        # moins de trois échantillons (≈ 30 m) : bout de raccord, écarté
        start = -1
        for i in range(len(xy) + 1):
            free = i < len(xy) and not covered[i]
            if free and start < 0:
                start = i
            if not free and start >= 0:
                part = xy[max(0, start - 1):min(len(xy), i + 1)]
                if len(part) >= 3:
                    kept.append(part)
                start = -1
        for (x, y), (dx, dy), c in zip(xy, dirs, covered):
            if not c:
                grid.setdefault(_cell(x, y), []).append((x, y, dx, dy))
    return kept


def bundle_slots(lines):
    """[(clé, [[(lat, lon), …], …]), …] dans l'ordre voulu de gauche à droite
    -> pour chaque ligne, [([(lat, lon), …], [slot, …]), …] : les tracés
    rééchantillonnés, recalés puis simplifiés, et le décalage de chaque point.
    Même algorithme que `bundleSlots` du serveur HexaTransit
    (src/proxy/shapes.ts) :

    1. Les variantes d'une même ligne sont réunies (`_dedupe`).
    2. Axes des couloirs : les lignes sont prises dans l'ordre ; chaque point
       se cale sur le point d'axe le plus proche déjà posé par une ligne
       précédente (à moins de RADIUS_M, même direction ou inverse ; l'axe
       suivi au point précédent est préféré), sinon il devient lui-même un
       point d'axe. Calées sur un même axe, les lignes d'un couloir restent
       parallèles au lieu de se croiser sans cesse.
    3. Sur chaque point d'axe, les lignes qui y passent prennent leur place
       dans l'ordre donné : rang − (n − 1) / 2, du côté de la direction de
       l'axe (une ligne parcourue dans l'autre sens inverse son décalage).
    4. Recalage et places sont lissés le long du tracé, puis le tracé est
       simplifié en gardant les points où le décalage change.
    """
    all_pts = [p for _, paths in lines for path in paths for p in path]
    if not all_pts:
        return [[] for _ in lines]
    lat0 = math.radians(sum(p[0] for p in all_pts) / len(all_pts))
    kx = EARTH_M * math.cos(lat0)

    samples = []
    for _, paths in lines:
        xys = [_resample([(lon * kx, lat * EARTH_M) for lat, lon in path], STEP_M)
               for path in paths if len(path) >= 2]
        samples.append([(xy, _directions(xy)) for xy in _dedupe(xys)])

    axis = []   # [x, y, dx, dy, lignes, propriétaire]
    grid = {}
    r2 = RADIUS_M * RADIUS_M
    snapped = []
    for li, per_line in enumerate(samples):
        per_path = []
        for pi, (xy, dirs) in enumerate(per_line):
            found, previous = [], None
            for (x, y), (dx, dy) in zip(xy, dirs):
                cx, cy = _cell(x, y)
                best, best_score = -1, r2
                for gx in (cx - 1, cx, cx + 1):
                    for gy in (cy - 1, cy, cy + 1):
                        for a in grid.get((gx, gy), ()):
                            ax, ay, adx, ady, _, owner = axis[a]
                            d2 = (ax - x) ** 2 + (ay - y) ** 2
                            if d2 > r2:
                                continue
                            score = d2 * STICKY if owner == previous else d2
                            if score <= best_score and abs(adx * dx + ady * dy) >= PARALLEL:
                                best, best_score = a, score
                previous = axis[best][5] if best >= 0 else None
                found.append(best)
            ids = []
            for a, (x, y), (dx, dy) in zip(found, xy, dirs):
                if a < 0:
                    axis.append([x, y, dx, dy, set(), (li, pi)])
                    a = len(axis) - 1
                    grid.setdefault(_cell(x, y), []).append(a)
                axis[a][4].add(li)
                ids.append(a)
            per_path.append(ids)
        snapped.append(per_path)

    out = []
    for li, per_line in enumerate(samples):
        result = []
        for (xy, dirs), ids in zip(per_line, snapped[li]):
            ox, oy, raw = [], [], []
            for (x, y), (dx, dy), a in zip(xy, dirs, ids):
                ax, ay, adx, ady, members, _ = axis[a]
                ox.append(ax - x)
                oy.append(ay - y)
                bundle = sorted(members)
                rank = bundle.index(li) - (len(bundle) - 1) / 2
                raw.append(rank if adx * dx + ady * dy >= 0 else -rank)
            mx = _smooth(_smooth(ox, SMOOTH), SMOOTH)
            my = _smooth(_smooth(oy, SMOOTH), SMOOTH)
            slots = _smooth(_smooth(raw, SMOOTH), SMOOTH)
            moved = [(x + mx[i], y + my[i]) for i, (x, y) in enumerate(xy)]
            keep = _simplify3([(x, y, s * SLOT_M) for (x, y), s in zip(moved, slots)], TOLERANCE_M)
            result.append(([(moved[i][1] / EARTH_M, moved[i][0] / kx) for i in keep],
                           [slots[i] for i in keep]))
        out.append(result)
    return out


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
        line['_coords'] = [p for p in coords if len(p) >= 2]
        lines.append(line)
    # Lignes côte à côte, dans l'ordre du fichier (celui de trafic.json)
    bundled = bundle_slots([
        (line['id'], [[(lat, lon) for lon, lat in p] for p in line['_coords']])
        for line in lines
    ])
    for line, paths in zip(lines, bundled):
        del line['_coords']
        line['paths'] = [encode_polyline([(lon, lat) for lat, lon in pts]) for pts, _ in paths]
        line['slots'] = [encode_values(slots) for _, slots in paths]
    return {'v': 2, 'lines': lines}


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
