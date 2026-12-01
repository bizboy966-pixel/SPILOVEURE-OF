---
name: Cache hors ligne du site
description: Périmètre de conservation des contenus du site en mode hors ligne.
---

Le cache hors ligne global du site doit se limiter aux contenus non sensibles. Les informations personnelles et financières ne doivent pas être ajoutées à ce cache; le Chat suit une politique distincte. L’accès hors ligne aux catalogues publics peut mémoriser uniquement l’identifiant du dernier compte pour sélectionner ses contenus locaux; cette indication ne valide jamais une session et doit disparaître à la déconnexion ou à l’expiration confirmée. Les données de compte ne sont pas restaurées hors ligne.

**Why:** L’utilisateur a choisi « Contenus non sensibles seulement » pour le cache hors ligne global. L’application ne peut pas vérifier une session hors réseau; un accès en lecture seule évite de copier profil et état financier tout en permettant de retrouver des catalogues déjà consultés.

**How to apply:** Mettre en cache uniquement l’interface et les contenus admissibles. Garder tout accès hors ligne explicitement en lecture seule, isoler les catalogues par compte, et ne jamais utiliser l’identifiant mémorisé pour autoriser une action métier.

Les annonces doivent être préchargées en arrière-plan et ne jamais bloquer l’affichage de la page pendant l’attente réseau.

**Why:** L’utilisateur demande que l’écran soit immédiatement utilisable après connexion et que les annonces arrivent sans écran de chargement bloquant.

**How to apply:** Réutiliser une copie récente et actualiser en arrière-plan; conserver le périmètre public, la durée de cache limitée et l’isolation par compte.
