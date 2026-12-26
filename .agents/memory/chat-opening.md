---
name: Ouverture instantanée du Chat
description: Le Chat s'ouvre dans la page chargée ; le code d'accès est mémorisé par adresse.
---

Le Chat s'ouvre sans rechargement sur le domaine principal (et dans l'APK). Il ne passe par `chat.` que la première fois ou si un code d'accès y est enregistré.

**Why:** l'utilisateur exige un passage instantané. Le code à six chiffres est stocké par origine du navigateur : ouvrir le Chat sur une autre adresse le contournerait. Ouvrir `chat.` sans session Chat déclenche aussi une vérification par e-mail.

**How to apply:** ouvrir la session avant de changer d'adresse ; tout nouveau réglage stocké localement et lié à la sécurité du Chat doit valoir sur les deux adresses.
