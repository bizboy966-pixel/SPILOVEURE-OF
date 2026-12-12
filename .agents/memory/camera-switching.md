---
name: Bascule caméra mobile
description: Bascule avant/arrière dans la caméra du Chat, y compris pendant une vidéo.
---

Sur navigateur mobile, `MediaStreamTrack.applyConstraints` avec un `facingMode` idéal peut réussir sans basculer l’appareil actif. Demander `getUserMedia` avec le `facingMode` exact (ou l’ID exact d’un périphérique vidéo de secours), après avoir arrêté la piste courante.

Pendant l’enregistrement, ne pas remplacer la piste source directement dans le flux de `MediaRecorder`, car le changement de pistes peut terminer l’enregistrement. Enregistrer le rendu vidéo depuis une piste stable `canvas.captureStream()` et dessiner la source caméra active dans ce canvas.

**Why:** Le bouton de bascule ne changeait pas d’appareil sur Android Chrome et restait désactivé pendant la vidéo.

**How to apply:** Garder le flux canvas et le microphone actifs pendant la vidéo; arrêter puis rouvrir uniquement la caméra source à chaque bascule, et appliquer le miroir avant à l’aperçu et au rendu canvas.
