---
name: Chargement des discussions
description: Exigence de rapidité et de résilience pour l’ouverture du Chat avec un historique volumineux.
---

À l’ouverture du Chat, afficher immédiatement les conversations locales disponibles,
puis charger les pages serveur sans attendre l’historique complet. Une panne ou un
retard sur une page suivante ne doit pas effacer les lignes déjà visibles; les
requêtes identiques doivent être partagées et rester isolées par compte.

**Why:** L’utilisateur a signalé des listes bloquées ou vides quand les comptes
contiennent beaucoup de conversations et de messages.

**How to apply:** Garder le chargement paginé, la reprise réseau et les caches
séparés par compte. Ne pas déclencher plusieurs lectures complètes concurrentes
pour la même page ou exiger le préchargement de tous les messages pour afficher
la liste.
