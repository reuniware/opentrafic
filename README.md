# OpenTrafic

Application Android et page web (PWA) d'information routière pour la France :
radars fixes, signalements des conducteurs, trafic observé, capteurs routiers
de l'État, météo et itinéraires avec estimation du trafic.

Le code est publié sous licence GPL-3.0-or-later (voir `LICENSE`).

## Installation

- **APK direct** : https://opentrafic-apk-sejnqq.freebuff.site/ (page d'accueil, bouton « Télécharger l'APK »).
- **F-Droid** : voir la fiche `fdroid/` (soumission en cours).
- **Navigateur** : https://opentrafic-apk-sejnqq.freebuff.site/app/

L'APK du site web se met à jour lui-même (téléchargement de la nouvelle version
depuis le site, avec accord de l'utilisateur). L'APK construit pour F-Droid
n'a pas cette mise à jour intégrée : c'est F-Droid qui gère les mises à jour.

## Contenu du dépôt

- `android-app/` : application Android (WebView + GPS + relais Bluetooth).
  - `app/src/main/java/com/reuniware/opentrafic/` : code Java.
  - `app/src/main/assets/` : copie locale de l'appli web (HTML, JS, CSS).
  - `app/src/main/AndroidManifest.xml` : version, permissions.
  - `build.sh` : compilation de l'APK signé (script et clé locaux, non publiés).
  - `build-fdroid.sh` : compilation de l'APK non signé pour F-Droid.
- `site/` : serveur (worker Cloudflare) et fichiers web (PWA, admin, vitrine).
- `tools/selfhost/server.mjs` : serveur Node autonome (même API).
- `fdroid/` : fiche de soumission et texte de demande d'inclusion.
- `GUIDE-REDEPLOIEMENT.md` : guide d'installation, d'exploitation et de mise à jour (version de l'auteur, hors dépôt public).

## Construire l'APK

Il faut un JDK 17 et le SDK Android (build-tools 34.0.0, platform android-34) :

```
export ANDROID_HOME=/chemin/vers/android-sdk
bash android-app/build-fdroid.sh      # APK non signé : android-app/build-fdroid/OpenTrafic-unsigned.apk
```

La version signée de l'auteur utilise un script et une clé locaux
(`android-app/build.sh`, `android-app/keys/opentrafic.keystore`), non publiés.

## Données et services

- Radars : data.gouv.fr (ministère de l'Intérieur, Licence Ouverte 2.0).
- Capteurs routiers : Bison Futé / DIR (données ouvertes).
- Carte : © contributeurs OpenStreetMap, tuiles `tile.openstreetmap.org`.
- Itinéraires : OSRM (serveur de démonstration).
- Géocodage : Nominatim.
- Météo : Open-Meteo.
- Aucun service payant, aucune clé d'API, aucun traceur publicitaire.

## Confidentialité

L'appli envoie au serveur configuré (OpenTrafic) la position, la vitesse, la
session et les signalements, pour le partage du trafic en temps réel. Le
serveur est celui du site ci-dessus ; il est auto-hébergeable avec
`site/worker.js` ou `tools/selfhost/server.mjs`. Les positions GPS des
utilisateurs sont visibles dans l'espace d'administration protégé par une clé.
