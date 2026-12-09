"""Regénère cities.csv (villes du mode voyage de l'appli) d'après GeoNames,
CC BY 4.0 : « milliers d'habitants;latitude;longitude;nom » par ville de
50 000 habitants et plus, les plus peuplées d'abord. En cas d'échec, le
fichier existant est gardé."""

import io
import pathlib
import urllib.request
import zipfile

URL = "https://download.geonames.org/export/dump/cities15000.zip"
OUT = pathlib.Path(__file__).resolve().parents[2] / "cities.csv"


def main():
    with urllib.request.urlopen(URL, timeout=120) as response:
        archive = zipfile.ZipFile(io.BytesIO(response.read()))
    rows = []
    for line in archive.read("cities15000.txt").decode("utf-8").split("\n"):
        f = line.split("\t")
        # PPLX : un quartier, pas une ville
        if len(f) > 14 and int(f[14]) >= 50000 and f[7] != "PPLX":
            rows.append((int(f[14]), float(f[4]), float(f[5]), f[1]))
    # Réponse tronquée ou format changé : ne pas publier une liste vide
    if len(rows) < 5000:
        raise SystemExit(f"Seulement {len(rows)} villes : cities.csv inchangé")
    rows.sort(key=lambda r: -r[0])
    OUT.write_text(
        "".join(f"{round(p / 1000)};{lat:.4f};{lon:.4f};{name}\n" for p, lat, lon, name in rows),
        encoding="utf-8",
        newline="\n",
    )
    print(f"{len(rows)} villes")


if __name__ == "__main__":
    main()
