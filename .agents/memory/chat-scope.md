---
name: Périmètre SPILOVEURE Chat
description: Contraintes exprimées par l’utilisateur pour le nouveau module de messagerie.
---

Ajouter uniquement un module SPILOVEURE CHAT, sans refonte ni modification des paiements, comptes, abonnements, données et autres services existants. Présenter l’architecture avant de modifier le code applicatif.

**Why:** L’utilisateur exige explicitement de préserver intégralement la finalité et les fonctionnalités de SPILOVEURE.

**How to apply:** Isoler les données et autorisations du nouveau Chat du support existant. Les comptes existants servent d’identité. Le périmètre initial a ensuite été étendu par la nouvelle procédure d’inscription, de vérification e-mail et de sessions distinctes : voir `registration-sessions.md`. Cette demande autorise uniquement les adaptations d’accès concernées, pas une refonte des autres fonctions.

Reproduire fidèlement l’image fournie, employer le logo officiel existant et remplacer uniquement l’entrée Trading de la navigation principale par Chat. Le logo supérieur et le bouton central SPILOVEURE ramènent à l’interface principale. Conserver les animations inverses synchronisées décrites dans le cahier des charges.

**Why:** L’utilisateur impose cette référence visuelle et ces interactions, sans variante créative.

**How to apply:** Ne pas utiliser les conversations ni les compteurs de l’image comme de fausses données réelles. Ne déclarer fonctionnelles que les capacités effectivement testées, et ne pas annoncer de chiffrement de bout en bout non implémenté.

Pour les bulles de discussion, les nouvelles captures de messages texte et vocaux priment : messages envoyés vert pâle, reçus blancs. Reproduire aussi la référence WhatsApp fournie : coins doux, contour fin et petite pointe courte, légèrement courbe, raccordée au coin inférieur droit pour l’envoyé et gauche pour le reçu. Éviter toute grande aile sous la bulle. Conserver les écrits sombres; les emojis intégrés au texte adoptent la même bulle, tandis que les stickers autonomes gardent leur présentation distincte.

**Why:** L’utilisateur a demandé ces couleurs et ces caractéristiques pour les messages envoyés et reçus, puis a fourni une référence précise. Il a ensuite montré que des pointes trop longues ne correspondent pas au modèle professionnel attendu.

**How to apply:** Ne pas rétablir les anciennes bulles bleues en reprenant la référence générale. Garder des pointes petites, symétriques et intégrées, sans modifier les accusés de réception ni transformer les stickers autonomes en pièces jointes ordinaires. Comparer le rendu connecté à la capture avant d’affirmer qu’il est fidèle; si le preview ne permet pas d’ouvrir une session, préciser cette limite.

Le panneau d’emojis se place sous le champ de message, comme un clavier ; le champ et le bouton d’envoi remontent au-dessus du panneau.

**Why:** L’utilisateur a répété cette disposition après un affichage incorrect des emojis au-dessus du champ.

**How to apply:** Garder le panneau dans la disposition principale de la discussion, sous la saisie, et préserver le bouton emoji/clavier.

Le bouton flottant Support doit être visible uniquement sur la page d’accueil, le dashboard principal, et absent des autres pages.

**Why:** L’utilisateur a explicitement restreint l’affichage de ce bouton au dashboard.

**How to apply:** Cette règle concerne le bouton flottant ; ne pas supprimer les autres accès au support sans demande.

Une onde vocale devient bleue uniquement après l’écoute par un destinataire ; la lecture par l’expéditeur ne la marque pas comme écoutée.

**Why:** L’utilisateur a précisé que seul le destinataire qui écoute doit déclencher le changement d’état, visible aussi chez l’expéditeur.

**How to apply:** Enregistrer les écoutes des destinataires côté serveur et propager leur état aux membres de la discussion. Ne jamais créer de reçu d’écoute lors de la lecture de son propre vocal.

Les discussions épinglées restent toujours avant les discussions non épinglées, même si ces dernières contiennent des messages non lus. Épingler et désépingler doit se refléter immédiatement.

**Why:** L’utilisateur a demandé que les épingles restent en haut et que leur modification soit fluide, sans actualisation manuelle.

**How to apply:** Prioriser l’épingle avant le compteur de non-lus et afficher le changement localement avant la réponse du serveur, avec retour arrière en cas d’échec.

Les stickers doivent rester distincts des photos et vidéos dans le Chat : toucher un sticker ouvre une feuille blanche depuis le bas avec poignée, fermeture, aperçu centré et actions Favoris, Pack de stickers et Modifier ; l’appui long ouvre près du sticker les réactions et uniquement Supprimer.

**Why:** L’utilisateur a corrigé plusieurs fois la confusion entre un sticker et une pièce jointe photo, puis a précisé que la feuille de sticker doit avoir un fond blanc plutôt que noir.

**How to apply:** Maintenir des chemins d’affichage et d’interaction séparés. L’appui long sur un message ouvre un menu-bulle compact ancré à la bulle, avec réactions proches ; pour un sticker, limiter ce menu à Supprimer. La feuille au toucher gère Favoris, Pack et Modifier.

Le Chat suit le standard visuel général SPILOVEURE décrit dans `visual-standard.md`, tout en conservant ses couleurs, sa navigation « Échanges, Contacts, Actus, Profil » et ses fonctions.

**Why:** Le cahier des charges de refonte autorise l’amélioration visuelle du Chat sans changer son identité, son organisation ni son comportement.

**How to apply:** Appliquer le standard visuel général avec des styles adaptés au Chat ; une demande visuelle ne doit pas modifier ses flux, API, données ou règles métier.

La barre flottante du Chat reprend les dimensions, les coins et la bordure de la navigation principale. Son bouton central avec le logo SPILOVEURE est surélevé comme le bouton Tâches du dashboard, tout en gardant le retour à l’accueil et les destinations propres au Chat.

**Why:** L’utilisateur a précisé que le logo central doit suivre la même élévation et la même forme que le bouton central du dashboard, et a répété cette exigence après une première version qui ne correspondait pas.

**How to apply:** Réutiliser les mêmes rayons et proportions du dashboard dans la barre du Chat et dans son animation de transition ; ne pas remplacer les onglets ni l’action du logo.

Les textes, conversations et métadonnées du Chat restent dans MongoDB sur le VPS. Les fichiers binaires du Chat (photos, vidéos, vocaux, documents, stickers et médias du fil/statuts) doivent être stockés dans un bucket Cloudflare R2 privé, avec envoi direct et liens de lecture temporaires après contrôle des droits.

**Why:** L’utilisateur veut éviter de surcharger le VPS avec les fichiers envoyés dans les conversations.

**How to apply:** Ne pas déplacer les textes ni les métadonnées de MongoDB vers R2. Garder les clés R2 hors du code et des messages; préserver l’écoute unique via un accès protégé; conserver les fichiers locaux tant qu’une migration vers R2 n’a pas été vérifiée. La conversion vidéo des stickers peut utiliser un fichier temporaire sur le VPS, mais le sticker final est stocké dans R2.

La vue unique du composeur doit être proposée pour les photos et rester disponible pour les vocaux pris en charge. La première ouverture consomme l’accès de ce destinataire par l’endpoint protégé; elle ne doit jamais mettre le média en cache.

**Why:** L’utilisateur a demandé une vue unique pour les photos envoyées depuis l’éditeur.

**How to apply:** Garder le consommateur par destinataire du backend, masquer l’option pour les types qui ne l’acceptent pas et préserver l’absence de cache pour ces médias.

L’enregistrement vocal du composeur démarre seulement après un appui suivi d’un glissement vers le haut ; ce geste verrouille l’enregistrement. Un simple tap ne démarre pas de vocal. Garder le bouton micro visuellement séparé du champ et à sa place actuelle à droite. Après l’envoi ou l’annulation, le bouton micro revient à sa position de départ.

**Why:** l’utilisateur a choisi le démarrage au glissement vers le haut plutôt qu’au simple appui, et a demandé que le bouton ne soit plus collé à la saisie.

**How to apply:** préserver ce geste et les commandes d’envoi/annulation lors des futures modifications de la barre de saisie ; réinitialiser aussi sa translation après l’arrêt d’un enregistrement.

Les pages de paramètres du profil doivent laisser assez d’espace de défilement sous leur dernier élément pour qu’il puisse remonter entièrement au-dessus de la barre de navigation fixe.

**Why:** l’utilisateur a signalé que la dernière explication de la section « Compte », comme « Changer de numéro », était masquée par la navigation inférieure.

**How to apply:** conserver une marge basse suffisante sur la page d’accueil des paramètres et sur chaque section défilable ; ajuster cette marge si la hauteur ou la position de la navigation fixe change.
