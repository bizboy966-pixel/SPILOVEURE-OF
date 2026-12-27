---
name: Double authentification admin
description: Règles de sécurité pour l’accès discret au panneau administrateur SPILOVEURE.
---

Toutes les API administrateur doivent exiger un jeton de vérification renforcée après TOTP. Le secret Authenticator est chiffré au repos, et les codes de secours sont hachés et à usage unique. La connexion admin peut démarrer sur le domaine principal (passage à usage unique par cookie, rien dans l’adresse), mais la session et le panneau n’existent que sur `adminbiz.spiloveure.org` ; les comptes ordinaires restent utilisables depuis le domaine principal.

**Why:** l’utilisateur veut saisir ses identifiants sur le site principal sans que celui-ci reçoive de session administrateur; le panneau contient des opérations sensibles.

**How to apply:** vérifier le domaine côté serveur à la connexion et sur les requêtes authentifiées; garder le jeton renforcé en mémoire seulement et ne pas exposer le secret TOTP dans les profils ou réponses utilisateur. La clé de chiffrement est dérivée du `JWT_SECRET`; une rotation de ce secret rend les graines TOTP existantes illisibles et doit être accompagnée d’une procédure de réinscription.

**How to apply:** `adminbiz.spiloveure.org` doit servir uniquement le panneau admin et ses écrans de connexion/vérification. Conserver les contrôles actuels par rôle et TOTP; ne pas ajouter de protection d’accès supplémentaire avant que l’utilisateur ait lui-même précisé la mesure souhaitée.

**Why:** l’utilisateur a demandé que le sous-domaine serve le même panneau avec les protections existantes, puis a demandé de pouvoir démarrer la connexion depuis le domaine principal avec redirection automatique. Toute protection supplémentaire reste à sa demande.
