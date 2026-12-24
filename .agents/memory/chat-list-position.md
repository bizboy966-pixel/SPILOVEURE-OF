---
name: Position de la liste des échanges
description: Règle de restauration du défilement dans la liste des discussions du Chat.
---

La liste des échanges commence en haut. Elle ne restaure une autre position que si l’utilisateur a fait défiler la liste manuellement, et elle conserve alors cette position au retour.

**Why:** l’utilisateur a signalé que la liste sautait automatiquement au dernier contact après un changement de page et a demandé de conserver uniquement la position choisie par défilement.

**How to apply:** ne pas sauvegarder ni restaurer les déplacements programmatiques comme une préférence ; conserver une marge de fin suffisante pour que la dernière discussion reste visible au-dessus des boutons flottants.
