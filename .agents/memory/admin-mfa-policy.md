---
name: Double authentification admin
description: Règles de sécurité pour l’accès discret au panneau administrateur SPILOVEURE.
---

Toutes les API administrateur doivent exiger un jeton de vérification renforcée après TOTP. Le secret Authenticator est chiffré au repos, et les codes de secours sont hachés et à usage unique.

L’administrateur se connecte sur le site principal comme un membre ordinaire, sans redirection. Le panneau s’ouvre par 4 appuis sur le niveau affiché sous son nom dans le menu, puis le code TOTP ; le bouton Retour du panneau revient à l’interface membre. Sur le web, le panneau se charge sur `adminbiz.` après les 4 appuis (comme `chat.` et `retrait.`), et le code y est demandé.

**Why:** l’utilisateur a explicitement refusé la connexion réservée à `adminbiz.` et la redirection automatique vers le panneau.

**How to apply:** ne pas bloquer la session d’un compte admin selon le domaine ; protéger les opérations par le jeton renforcé (gardé en mémoire seulement). `adminbiz.spiloveure.org` tapé à la main ne doit jamais ouvrir le panneau : il renvoie vers l’espace utilisateur ; la session membre est partagée avec lui, pas le jeton renforcé. La clé TOTP est dérivée du `JWT_SECRET` : une rotation impose une réinscription.
