---
name: Installation de la PWA
description: Périmètre du pop-up PWA après connexion et détection d'une installation déjà faite.
---

Le parcours d’ajout à l’écran d’accueil concerne la PWA du site, pas l’APK Capacitor officielle. Après une installation reconnue, ne plus proposer le pop-up à chaque connexion sur le même contexte d’installation.

**Why:** L’utilisateur a précisé le 24 décembre 2026 qu’il parlait uniquement de la PWA et qu’une installation terminée ne doit pas être redemandée lors des connexions suivantes.

**How to apply:** Sur Android, utiliser le résultat de l’invite d’installation et l’événement `appinstalled` pour garder une marque locale. Sur iPhone, aucun événement Web ne confirme le toucher sur « Ajouter à l’écran d’accueil »; reconnaître l’ouverture en mode autonome et expliquer que Safari ne peut pas sonder la présence de l’icône depuis une session navigateur ordinaire.
