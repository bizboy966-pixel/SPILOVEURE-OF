---
name: Durée de vie des URL du cache média
description: Propriété des URL Blob réutilisées par le cache média partagé du Chat.
---

Une URL Blob récupérée depuis le cache média est partagée et réutilisable. Un composant consommateur ne doit pas la révoquer à sa fermeture; il ne révoque que les URL Blob qu’il a créées et qui ne sont pas enregistrées dans le cache.

**Why:** Révoquer l’URL d’un statut à la fermeture du lecteur laissait cette URL invalide dans la table mémoire. À la réouverture, le cache renvoyait cette même URL révoquée, ce qui affichait un écran noir malgré un cache disque valide.

**How to apply:** Avant toute révocation d’une URL Blob obtenue par `protectedFileUrl` ou le cache partagé, vérifier si le cache la possède. Préserver les garanties de durée de conservation, de portée et d’isolation par utilisateur.
