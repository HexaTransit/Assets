---
applyTo: "logo/**/trafic.json,logo/**/shapes.geojson,logo/**/country.json"
---
- `trafic.json` suit `.github/models/trafic.schema.json` ; `companyId` unique,
  de la forme `<pays>-<réseau>`, égal au dossier du réseau.
- Les `lineId` des groupes de lignes sont des `route_id` du flux.
- `gtfsRTUrl` : flux d'alertes GTFS-RT accessible publiquement.
- `shapes.geojson` : une entité par ligne du réseau, identifiants alignés sur
  `trafic.json`.
- `country.json` : noms traduits (fr, en au minimum), code pays ISO en minuscules.
