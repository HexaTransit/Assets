---
applyTo: "logo/**/rules.json,rules.php"
---
Particularités d'un flux : `modeFixes`, `brands`, `modeLogos`, `missionCode`,
`copiedLines`, `markerIcons`.

- Un motif `match` est une regex : vérifie qu'il ne capture pas d'autres
  courses que celles visées (ancres `^`, `\b`).
- Dans `brands`, ordre du plus précis au plus général : la première règle qui
  correspond gagne.
- Une marque présente dans plusieurs flux doit garder le même nom et le même
  fichier logo partout.
- `logo` d'une marque : fichier existant dans le dossier du réseau.
- Rien de ce qui est propre à un réseau ne doit être demandé à l'appli : si la
  PR suggère de coder une exception dans l'appli, propose plutôt une règle ici.
