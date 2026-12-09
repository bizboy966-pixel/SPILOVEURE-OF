---
name: Notifications du Chat
description: Portée web choisie par l’utilisateur et distinction entre alertes, sons et reçus de lecture.
---

L’utilisateur a choisi de réaliser d’abord les notifications web, avec des réglages généraux et par discussion, des sons proposés ou importés et les actions Répondre et Marquer comme non lu.

**Why:** L’utilisateur a choisi « Web d’abord » après explication des différences entre navigateur et application Android.

**How to apply:** Ne pas présenter le choix des sonneries système du téléphone ou la réponse intégrée à une notification Android comme une capacité du navigateur. Ne pas annoncer une livraison site fermé sans vérifier la configuration push, les autorisations et un envoi réel.

Quand le compte principal est connecté et que le Chat est autorisé, créer sa session Chat de façon à charger le compteur de messages non lus dans la navigation principale, sur le site et dans la PWA. Respecter une déconnexion explicite du Chat.

**Why:** L’utilisateur a demandé que les messages non lus apparaissent sur l’entrée Chat dès le tableau de bord et que cette entrée ouvre le Chat.

**How to apply:** N’ouvrir la session automatiquement qu’après contrôle serveur de l’identité et de la vérification e-mail. Ne pas contourner la vérification ni réactiver une session explicitement déconnectée.

« Marquer comme non lu » est un rappel personnel, pas une annulation des reçus de lecture déjà transmis.

**Why:** Les coches bleues représentent une lecture réelle ; les révoquer ferait croire à l’expéditeur que le message n’a jamais été vu.

**How to apply:** Conserver les vrais reçus de lecture lorsqu’un utilisateur remet une discussion en non lu.

Les sons importés doivent pouvoir atteindre 4 Mo ; si le fichier dépasse cette taille, préparer automatiquement un extrait audio lisible du début.

**Why:** L’utilisateur a demandé d’augmenter la limite et de découper automatiquement, plutôt que refuser le fichier volumineux.

**How to apply:** La limite porte sur le fichier audio final. Ne jamais couper directement les octets d’un format compressé au risque de rendre le son illisible.
