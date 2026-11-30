---
applyTo: "logo/**/lines_picto.csv"
---
Colonnes : `agency_id;line_id;lineName;logoPath;type;isPriority;darkMode`,
séparateur `;`, 7 colonnes minimum par ligne.

- `line_id` = `route_id` du GTFS du flux (`transitous.json` du réseau) ; pas de
  doublon pour une même agence.
- `logoPath` relatif au dossier du réseau, fichier existant.
- `type` cohérent avec le dossier du logo (metro, tram, bus, rer, train…).
- `darkMode` à 1 uniquement si le logo est prévu pour le thème sombre.
- Même ligne commerciale = même fichier logo d'un flux à l'autre.
