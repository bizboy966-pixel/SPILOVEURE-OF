---
name: Aperçu relié à la production
description: L'utilisateur veut que l'aperçu Replit et le site en ligne partagent la même base.
---

L'aperçu Replit passe par l'API du VPS : il lit et écrit les vraies données. Ne pas créer de base séparée pour l'aperçu ni basculer le workflow en mode isolé.

**Why:** demande explicite de l'utilisateur.

**How to apply:** toute action dans l'aperçu est réelle (les tests restent simulés) ; les changements du serveur ne s'y voient qu'après la mise à jour du VPS.
