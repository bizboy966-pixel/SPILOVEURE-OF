---
name: Capacité des imports serveur
description: Règle produit pour la taille des fichiers importés vers les stockages serveur.
---

Les imports vers le serveur n’ont aucun plafond fixe de taille. Ils ne doivent être refusés que lorsque l’espace de stockage disponible ne suffit plus, avec un message qui explique le manque d’espace plutôt que d’accuser la taille du fichier.

**Why:** L’utilisateur a précisé que tous les imports doivent rester possibles tant que le serveur a de la place.

**How to apply:** Appliquer cette règle à tous les flux de fichiers enregistrés sur le serveur, côté interface et API; garder le contrôle de capacité réelle et annoncer clairement le stockage plein ou insuffisant.
