---
name: Ouverture rapide du site
description: Règles à garder pour que l'ouverture et les changements de page restent rapides.
---
- Découper seulement les gros blocs (Chat, clavier emoji, administration), pas chaque route.
  **Why:** avec `asyncRoutes` d'Expo Router, chaque page attendait son fichier : navigation 3 à 10 fois plus lente sur mobile.
- Charger ces blocs avec `deferred()`, pas `React.lazy`.
  **Why:** Suspense garde l'indicateur au moins 300 ms même si le fichier est déjà là.
- Les nouvelles pages admin vivent hors de `app/`, avec une route d'une ligne.
- La session mémorisée sert seulement à afficher : jamais de solde ni de gains dedans ; le serveur reste juge.
- Un fichier `/_expo/` absent doit répondre 404 (jamais la page d'accueil), sinon la reprise après mise à jour échoue.
- Mesurer avec la vraie version de départ : les points de sauvegarde automatiques peuvent déjà contenir une partie du travail.
