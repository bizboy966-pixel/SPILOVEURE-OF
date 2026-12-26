---
name: Connexion partagée entre sous-domaines
description: Un seul compte connecté sur le domaine principal, le chat et le retrait ; admin isolé.
---

Les sous-domaines ne sont que des adresses du même site : une connexion vaut pour le domaine principal, le chat et le retrait, et les formulaires de mot de passe/code s'affichent uniquement sur le domaine principal. La console admin reste exclue du partage.

**Why:** l'utilisateur ne veut ni se reconnecter ni voir ses identifiants enregistrés sous un sous-domaine ; les sous-domaines servent à la sécurité, pas à séparer les comptes.

**How to apply:** tout nouveau jeton, cookie ou déconnexion doit rester cohérent entre ces adresses. Ne jamais rediriger avant que le navigateur de routes soit monté (page blanche), ni construire une redirection depuis l'URL du navigateur dans un effet de route (elle peut être en retard).
