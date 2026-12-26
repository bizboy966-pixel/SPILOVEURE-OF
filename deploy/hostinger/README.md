# Déployer SPILOVEURE sur un VPS Hostinger (Docker)

3 conteneurs : `mongo` (base de données, jamais exposée), `backend` (FastAPI, 1 worker),
`web` (Caddy : site + HTTPS automatique + `/api` → backend). `adminbiz.spiloveure.org`
sert le même bundle Web mais n’autorise que le panneau administrateur et ses écrans
de connexion/vérification. `chat.spiloveure.org` ouvre le Chat utilisateur et
`retrait.spiloveure.org` ouvre la page des retraits; les deux sous-domaines servent
le même bundle que le site principal et gardent l’API sur `spiloveure.org`.
Les appels API depuis ce sous-domaine restent sur la même origine. Le backend
refuse la connexion du compte admin depuis `spiloveure.org` et bloque aussi les
requêtes authentifiées du compte admin reçues sur le domaine principal. Les autres
comptes continuent d’utiliser le domaine principal.

## 1. Récupérer le code
```bash
cd /opt && git clone -b main https://github.com/<votre-compte>/<votre-depot>.git spiloveure
cd /opt/spiloveure/deploy/hostinger
```

## 2. Créer les 3 fichiers de configuration (jamais dans GitHub)
```bash
   cp .env.example .env                 # DOMAIN=test.spiloveure.org (puis spiloveure.org)
cp backend.env.example backend.env   # copier les valeurs depuis Emergent → Re-publish → Secrets
cp frontend.env.example frontend.env # même domaine que DOMAIN + clés Firebase publiques
nano backend.env
```
`MONGO_URL` est déjà réglé dans docker-compose (mongodb://mongo:27017) — ne pas le mettre.
Le build web prend automatiquement `https://${DOMAIN}` comme adresse API, même si `frontend.env` contient une ancienne URL.
Gardez le **même DB_NAME** et le **même JWT_SECRET** qu'en production.

## 3. Le domaine doit pointer vers le VPS AVANT le démarrage
Cloudflare : enregistrement A `test` → IP du VPS, **nuage gris (DNS only)** pour que le
certificat HTTPS soit délivré. Les enregistrements A `adminbiz`, `chat` et `retrait`
doivent aussi pointer vers la même IP. Garder `DOMAIN=spiloveure.org` dans `.env` :
Caddy reçoit les quatre noms et renouvelle le HTTPS automatiquement. Ports 80 et 443
ouverts dans le pare-feu.

## 4. Démarrer
```bash
docker compose up -d --build
docker compose logs -f backend      # Ctrl+C pour quitter
```
Test : `https://test.spiloveure.org` et `https://test.spiloveure.org/api/config`.

## 5. Importer la base de production (sans perte)
1. Emergent → Re-publish → Database → copier l'URL → https://mongodb-viewer-2.emergent.host/ → **Dump DB** → télécharger.
2. Envoyer le fichier sur le VPS dans `/opt/spiloveure/deploy/hostinger/dump/` puis le décompresser.
3. Restaurer :
```bash
docker compose exec mongo mongorestore --drop /dump
docker compose restart backend
```
(`--drop` remplace les collections déjà créées au premier démarrage.)

## 6. Bascule finale (heure calme)
1. Faire un **dernier Dump DB** juste après avoir mis Emergent hors ligne, puis refaire l'étape 5.
2. `.env` et `frontend.env` → `spiloveure.org`, puis `docker compose up -d --build`.
3. Cloudflare : `spiloveure.org` → IP du VPS.
4. Changer l'URL des webhooks chez Biz-transPay, AshTech, MoneyFusion, IziChange :
   `https://spiloveure.org/api/webhooks/<fournisseur>`.

## Mises à jour
Ajouter les origines exactes actives à `CORS_ORIGINS` dans `backend.env`, sans
supprimer les autres encore utilisées. La configuration complète de production est :
`CORS_ORIGINS=https://spiloveure.org,https://adminbiz.spiloveure.org,https://chat.spiloveure.org,https://retrait.spiloveure.org`.
Ne pas utiliser de joker. Les contrôles d’origine des sessions utilisateur et du
WebSocket Chat acceptent les origines configurées du site, du Chat et des retraits;
ils n’autorisent pas `adminbiz` à agir comme une origine utilisateur sur le domaine
principal. Le rôle admin et la validation TOTP existants restent obligatoires.

Pour les envois de médias Chat depuis le nouveau domaine, ajouter aussi
`https://chat.spiloveure.org` à `R2_ALLOWED_ORIGINS` avant d’appliquer la règle CORS
du bucket avec `backend/scripts/configure_messenger_r2_cors.py --apply`. Cette
commande modifie la configuration externe du bucket; elle n’est pas exécutée par
une simple mise à jour du dépôt.

```bash
cd /opt/spiloveure && git pull && cd deploy/hostinger
docker compose exec -T backend python - < ./migrate-uploads.py
docker compose up -d --build
```

La commande de migration doit s’exécuter **avant** la reconstruction, pendant
que l’ancien backend tourne encore. Elle copie les fichiers de
`/app/backend/uploads` vers le volume persistant `/data/uploads`, conserve les
sous-dossiers du Chat et ne remplace jamais un fichier différent. Si elle
signale un conflit ou une erreur, ne reconstruisez pas le backend avant d’avoir
résolu le problème. Pour une première installation sans ancien conteneur, passez
directement à `docker compose up -d --build`.

## Relier le preview Replit à l’API du VPS
Le preview peut appeler l’API HTTPS du VPS par le proxy de développement Replit.
MongoDB reste privé dans Docker ; ne publiez pas le port `27017` et ne configurez
pas de tunnel SSH pour ce flux.

1. Mettre à jour et reconstruire le VPS avec les changements du dépôt, puis vérifier
   que `backend.env` contient `CORS_ORIGINS=https://spiloveure.org`.
2. Dans Replit, définir `SPV_PREVIEW_API_UPSTREAM=https://spiloveure.org` uniquement
   dans l’environnement **Development**, puis redémarrer le workflow `SPILOVEURE`.
   Laisser `EXPO_PUBLIC_BACKEND_URL` vide dans le preview Web : les appels restent
   sur le domaine Replit et le gateway les relaie à l’API VPS.
3. Chaque requête du preview utilisera alors la base réelle et pourra créer ou
   modifier des données de production. Le workflow Replit ne démarre plus de
   MongoDB ni de backend local ; sans `SPV_PREVIEW_API_UPSTREAM`, il s’arrête
   explicitement au lieu de basculer vers une base locale.

## Sauvegarde manuelle de la base
```bash
docker compose exec mongo mongodump --out /dump/backup-$(date +%F)
```
