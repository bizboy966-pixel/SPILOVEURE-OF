---
name: Contextes de dépendances
description: Pourquoi l’environnement de validation local et le build Hostinger doivent rester distincts.
---

Ne pas confondre le verrouillage du workspace de développement avec celui du frontend construit sur Hostinger, et ne pas remplacer automatiquement le second par le premier.

**Why:** La résolution fraîche des outils locaux a nécessité un runtime Node plus récent que celui du build Hostinger verrouillé. Une installation locale réussie ne prouve donc pas que les dépendances utilisées sur le VPS sont les mêmes.

**How to apply:** Vérifier les dépendances et capacités du conteneur cible avant de livrer une fonctionnalité dépendante du runtime, notamment les transports WebSocket. Conserver les validations dans une base locale isolée : le démarrage complet de la plateforme lance aussi des traitements métier existants.

Les compilations EAS doivent choisir leur version de Node indépendamment de
Replit et de Hostinger.

**Why:** Même pour un APK de production, EAS installe les dépendances de
développement. Son image Android par défaut peut fournir une version de Node
plus ancienne que celle exigée par un outil de lint transitif.

**How to apply:** Vérifier la version Node dans les journaux du build EAS et
respecter les moteurs exigés par le lockfile, sans désactiver leurs contrôles.

L’utilisateur confirme mettre à jour le site sur le VPS Hostinger manuellement avec des commandes. Séparer explicitement l’envoi du code sur GitHub du déploiement sur le VPS. La branche que Hostinger a montrée pour ses pulls est `origin/main`; un push sur une branche de travail ne suffit donc pas pour que le VPS voie les changements.

**Why:** L’utilisateur veut préparer Android sans perturber son site en service et demande à être prévenu avant une action pouvant affecter Hostinger. Un push antérieur avait bien atteint GitHub, mais seulement une branche qui n’était pas celle lue par Hostinger.

**How to apply:** Vérifier la branche distante réellement utilisée avant de demander un redémarrage; préserver les changements déjà sur `main` lors d’une fusion et ne jamais forcer son écrasement. Un push GitHub n’est pas une autorisation de déployer sur Hostinger : ne pas exécuter les commandes de mise à jour du VPS sans demande explicite.

Pour les vérifications navigateur locales, préférer le Chromium déjà disponible dans le `PATH` au navigateur téléchargé automatiquement par Playwright.

**Why:** Le binaire Playwright en cache peut exister sans trouver ses bibliothèques natives sous NixOS, alors que le Chromium système est autonome et fonctionne. Cela évite des installations inutiles.

**How to apply:** Détecter `command -v chromium` et le passer comme `executablePath` aux vérifications locales, sans imposer ce chemin Nix au code applicatif ou au VPS.

Les tests backend du workspace doivent être lancés avec le Python système 3.12 et le chemin explicite des dépendances locales; la commande pytest du dossier `.pythonlibs` peut viser une autre version. Certains tests d’intégration dépendent aussi de `MONGO_URL`, d’une configuration TOTP admin ou du chemin `/app` du conteneur.

**Why:** Le workspace n’est pas le conteneur Hostinger : plusieurs tests d’intégration ne peuvent pas reproduire ici son stockage, sa base externe ou l’état MFA.

**How to apply:** Pour valider une modification, lancer d’abord les tests isolés qui couvrent directement le code; signaler séparément les suites bloquées par ces prérequis au lieu de les traiter comme des régressions applicatives.
