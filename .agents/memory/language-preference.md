---
name: Préférence de langue locale
description: Priorité du choix de langue stocké sur l’appareil par rapport à la préférence du compte.
---

Une langue explicitement choisie sur cet appareil reste prioritaire. La préférence du compte sert uniquement à initialiser la langue lorsqu’aucun choix local n’existe.

**Why:** l’écran de langue indique que le choix est conservé sur l’appareil; resynchroniser la préférence du compte à chaque changement annulait le choix local.

**How to apply:** attendre le chargement du stockage local avant d’appliquer la préférence du compte, puis ne pas la resynchroniser tant que l’appareil a son propre choix.
