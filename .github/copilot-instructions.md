# Dépôt Assets de HexaTransit

Ce dépôt contient les données propres à chaque réseau de transport, publiées
sur https://hexatransit.fr/assets/ et téléchargées par l'appli mobile Flutter
HexaTransit. L'appli est générique et mondiale : **aucune particularité d'un
réseau ne doit être codée dans l'appli, elle vit ici**. Le `README.md` est la
référence des formats.

Réponds en français. Signale uniquement des problèmes concrets (données qui
casseraient l'appli ou donneraient un affichage faux), pas des remarques de style.

## Organisation

`logo/<pays ISO minuscule>/<dossier réseau>/` donne le réseau `<pays>-<dossier>`
et contient `transitous.json`, `lines_picto.csv`, `trafic.json`, `rules.json`
(facultatif), `shapes.geojson` (facultatif) et les images par mode.

## Ce que l'appli attend

- `lines_picto.csv` : `agency_id;line_id;lineName;logoPath;type;isPriority;darkMode`.
  Une ligne de moins de 7 colonnes est ignorée sans erreur. Un `line_id` doit
  être un `route_id` du GTFS du flux Transitous. Pas de doublon `line_id` pour
  une même agence.
- `rules.json` : motifs en expressions régulières (insensibles à la casse sauf
  `missionCode`). Dans `brands`, la première règle qui correspond gagne : la
  plus précise doit venir avant la plus générale (`OUIGO TC` avant `OUIGO`).
- Une même marque publiée par plusieurs flux (Eurostar : SNCF, Eurostar, SNCB,
  OpenOV) doit utiliser **le même fichier logo**, sinon les pastilles ne sont
  pas regroupées dans l'appli.
- Les chemins de logos sont relatifs au dossier du réseau (`metro/A.png`) ;
  chaque fichier cité doit exister.
- `trafic.json` : respecte `.github/models/trafic.schema.json` ; `companyId`
  unique et préfixé par le pays.

## Vérifications existantes

Les scripts de `.github/scripts/` (syntaxe, structure, chemins de logos, schéma
trafic, tracés, règles, routes GTFS) tournent déjà en CI. Le workflow
`app-conformity.yml` passe les données de la PR aux analyseurs de l'appli et
relance ses tests. Ne répète pas ce que ces contrôles détectent déjà ; cherche
ce qu'ils ne voient pas : mauvaise marque ou mauvais logo, motif trop large qui
capturerait d'autres lignes, mode erroné, ordre des règles, incohérence entre
flux d'une même marque.
