# Demande d'inclusion F-Droid — OpenTrafic

Titre à donner à la « issue » sur https://gitlab.com/fdroid/rfp/-/issues :

```
Add OpenTrafic (com.reuniware.opentrafic) - traffic, speed cameras and routing in France
```

Corps de la demande (à copier-coller tel quel) :

---

APPLICATION ID: `com.reuniware.opentrafic`

- Code source : https://github.com/reuniware/opentrafic (GPL-3.0-or-later)
- Fiche prête : `fdroid/metadata/com.reuniware.opentrafic.yml` (dans ce dépôt ;
  le contenu est recopié plus bas)
- Version proposée : 1.44 (versionCode 45), étiquette `v1.44`
  (commit `14a57c68ae891e2f683bdc07aef5eb6d65bff59a`, cible de l'étiquette)
- Site : https://opentrafic-apk-sejnqq.freebuff.site/
- APK non signé produit depuis ce commit : 385 173 octets
- Métadonnées Fastlane dans le dépôt : `fastlane/metadata/android/`
  (en-US et fr-FR : titre, description courte et longue, changelog 45,
  icône 512×512, 4 captures 412×915)

## Pourquoi cette appli

OpenTrafic donne l'état du trafic routier en France sans clé d'API ni service
payant : radars fixes (data.gouv.fr, ministère de l'Intérieur), signalements
des conducteurs, vitesse observée, capteurs Bison Futé / DIR, météo
Open-Meteo, itinéraires OSRM, carte OpenStreetMap. Pas de publicité, pas de
traceur, pas de compte utilisateur. La version Android est un WebView qui
embarque la page locale : aucune page distante n'est chargée au démarrage.

## Anti-features déclarées

- `TetheredNet` : l'appli parle au serveur OpenTrafic (URL fixe) pour le
  partage du trafic. Le serveur est libre et auto-hébergeable (`site/worker.js`,
  `tools/selfhost/server.mjs`), mais l'URL n'est pas modifiable dans l'appli.
- `Tracking` : la position GPS, la vitesse et les signalements sont envoyés
  par défaut au serveur pour alimenter la carte de trafic.

## Mises à jour

L'étiquette `v1.44` existe sur GitHub et pointe sur le commit
`14a57c68ae891e2f683bdc07aef5eb6d65bff59a` (référence de l'étiquette :
`17950cb4bafe05a890ab317629e6af6caf14bd6a`). `UpdateCheckMode: Tags` suit
donc bien les versions publiées.

L'APK distribué sur le site de l'auteur propose une mise à jour intégrée
(téléchargement de l'APK depuis le site, après accord de l'utilisateur, avec
la même clé de signature). Ce mécanisme est **désactivé dans la compilation
F-Droid** : `build-fdroid.sh` ajoute `assets/fdroid-build.txt`, et
`MainActivity.isFdroidBuild()` désactive alors `checkForUpdate()`. L'APK F-Droid
n'utilise donc ni la permission `REQUEST_INSTALL_PACKAGES` ni le receveur
`UpdateRelaunchReceiver` (présents dans le manifeste, inactifs dans ce cas).

## Remarques pour la compilation

- Compilation sans Gradle : `aapt2`, `javac`, `d8`, `zipalign` (script
  `build-fdroid.sh`, sous-dossier `android-app`).
- `prebuild` installe `platforms;android-34` et `build-tools;34.0.0` ; JDK 17
  suffit (testé avec OpenJDK 17).
- Aucune dépendance propriétaire, aucune bibliothèque précompilée, pas de
  traceur, pas de service Google.
- L'APK F-Droid est signé par F-Droid : il ne s'installe pas par-dessus l'APK
  du site (clé différente). Désinstaller l'APK du site avant d'installer la
  version F-Droid.
- Les tuiles de carte viennent de `tile.openstreetmap.org`, soumises à la
  politique d'usage OSM. Si F-Droid demande un autre fournisseur, c'est
  modifiable.

## Fiche de métadonnées

```yaml
Categories:
  - Navigation
License: GPL-3.0-or-later
AuthorName: OpenTrafic
WebSite: https://opentrafic-apk-sejnqq.freebuff.site/
SourceCode: https://github.com/reuniware/opentrafic
IssueTracker: https://github.com/reuniware/opentrafic/issues

AutoName: OpenTrafic
Summary: Trafic routier, radars et itinéraires en France
Description: |-
  OpenTrafic donne l'état du trafic routier en France, sur une carte
  OpenStreetMap, sans compte, sans publicité et sans traceur.

  - Radars fixes : liste officielle data.gouv.fr (ministère de l'Intérieur).
  - Signalements des conducteurs : ralentissement, accident, obstacle,
    contrôle, route fermée, travaux.
  - Vitesse réelle partagée entre téléphones et capteurs routiers de l'État
    (Bison Futé / DIR) pour voir où le trafic ralentit.
  - Itinéraires et alternatives (OSRM), temps de trajet estimé, heure
    d'arrivée, météo prévue (pluie, neige, orages, brouillard).
  - Guidage vocal, mode tunnel, relais Bluetooth entre téléphones sans réseau,
    messages aux utilisateurs proches.

  L'application Android est une page locale embarquée (WebView) : aucune page
  distante n'est chargée au démarrage. Elle envoie au serveur OpenTrafic la
  position, la vitesse et les signalements pour partager le trafic en temps
  réel. Le serveur est libre et auto-hébergeable (site/worker.js,
  tools/selfhost/server.mjs).

RepoType: git
Repo: https://github.com/reuniware/opentrafic.git

Builds:
  - versionName: '1.44'
    versionCode: 45
    commit: 14a57c68ae891e2f683bdc07aef5eb6d65bff59a
    subdir: android-app
    prebuild:
      - sdkmanager "platforms;android-34" "build-tools;34.0.0"
    build:
      - bash build-fdroid.sh
    output: build-fdroid/OpenTrafic-unsigned.apk

AutoUpdateMode: None
UpdateCheckMode: Tags
CurrentVersion: '1.44'
CurrentVersionCode: 45

AntiFeatures:
  - TetheredNet
  - Tracking
```

---

## Autre voie : demande de fusion sur fdroiddata

Le contenu prêt à coller (titre, description, cases à cocher, branche, nom du
fichier) est dans `fdroid/MR-fdroiddata.md`.

Résumé :

1. Crée un « fork » de https://gitlab.com/fdroid/fdroiddata.
2. Crée une branche `com.reuniware.opentrafic` (pas sur `master`).
3. Ajoute le fichier `metadata/com.reuniware.opentrafic.yml` avec le contenu
   de `fdroid/metadata/com.reuniware.opentrafic.yml` (sans les lignes de
   commentaire du haut, sans commentaire dans `Builds`).
4. Ouvre une demande de fusion vers `fdroid/fdroiddata`, branche `master`.
   Le modèle de fdroiddata s'affiche tout seul : remplace-le par le texte de
   `fdroid/MR-fdroiddata.md`.

## Note sur le champ `commit`

Le modèle de demande de fusion de fdroiddata impose le hash complet :
« The `commit` field should be the full hash. Please don't use tag or branch
in commit. » Le champ `commit` garde donc `14a57c68…`, qui est exactement le
commit visé par l'étiquette `v1.44`. L'étiquette est vérifiée sur GitHub :
`refs/tags/v1.44` = `17950cb4bafe05a890ab317629e6af6caf14bd6a` (étiquette
annotée) → commit `14a57c68ae891e2f683bdc07aef5eb6d65bff59a`. Le lien avec
l'étiquette est rappelé en commentaire dans la fiche et dans le texte de la
demande.
