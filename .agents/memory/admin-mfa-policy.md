---
name: Double authentification admin
description: Règles de sécurité pour l’accès discret au panneau administrateur SPILOVEURE.
---

Toutes les API administrateur doivent exiger un jeton de vérification renforcée après TOTP. Le secret Authenticator est chiffré au repos, et les codes de secours sont hachés et à usage unique. Le compte administrateur ne doit s’authentifier et utiliser son panneau que depuis `adminbiz.spiloveure.org`; les comptes ordinaires restent utilisables depuis le domaine principal.

**Why:** le domaine principal ne doit plus ouvrir de session administrateur; le panneau contient des opérations sensibles.

**How to apply:** vérifier le domaine côté serveur à la connexion et sur les requêtes authentifiées; garder le jeton renforcé en mémoire seulement et ne pas exposer le secret TOTP dans les profils ou réponses utilisateur. La clé de chiffrement est dérivée du `JWT_SECRET`; une rotation de ce secret rend les graines TOTP existantes illisibles et doit être accompagnée d’une procédure de réinscription.

**How to apply:** `adminbiz.spiloveure.org` doit servir uniquement le panneau admin et ses écrans de connexion/vérification. Conserver les contrôles actuels par rôle et TOTP; ne pas ajouter de protection d’accès supplémentaire avant que l’utilisateur ait lui-même précisé la mesure souhaitée.

**Why:** l’utilisateur a demandé que le sous-domaine serve le même panneau avec les protections existantes, puis a précisé que le domaine principal ne doit plus ouvrir le compte administrateur. Toute protection supplémentaire reste à sa demande.
