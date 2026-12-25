---
name: Dégagement de la navigation flottante
description: Règle commune pour éviter que la navigation fixe masque le contenu en bas des pages.
---

Sur chaque page avec la navigation flottante, la fin du contenu doit pouvoir
défiler entièrement au-dessus de la barre. Sur le web mobile, garder
l’espacement de sécurité inférieur et réserver aussi une marge de défilement
suffisante après la hauteur mesurée de la barre.

**Why:** L’utilisateur a signalé à plusieurs reprises que la navigation fixe
masquait les dernières informations; sa capture du dashboard web montre aussi
le graphique derrière la barre.

**How to apply:** Séparer la position de la barre de la marge de fin des vues
défilables. Réutiliser la hauteur mesurée et ne pas supprimer l’inset web pour
résoudre un recouvrement du contenu.
