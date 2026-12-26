# Demande d'inclusion F-Droid — OpenTrafic

À déposer soit comme « issue » sur https://gitlab.com/fdroid/rfp/-/issues,
soit comme demande de fusion sur https://gitlab.com/fdroid/fdroiddata avec le
fichier `fdroid/metadata/com.reuniware.opentrafic.yml` (dans `metadata/`).

---

APPLICATION ID: `com.reuniware.opentrafic`

Code source : https://github.com/reuniware/opentrafic

Métadonnées (déjà dans `fdroid/metadata/com.reuniware.opentrafic.yml`) :
`Navigation`, `GPL-3.0-or-later`, `SourceCode`, `IssueTracker`, `RepoType: git`,
`Repo`.

## Pourquoi cette appli

OpenTrafic donne l'état du trafic routier en France sans clé d'API ni service
payant : radars fixes (data.gouv.fr), signalements des conducteurs, vitesse
observée, capteurs Bison Futé / DIR, météo Open-Meteo, itinéraires OSRM. Elle
respecte la vie privée hors de son propre serveur : pas de publicité, pas de
traceur, pas de compte utilisateur. La version Android est un WebView qui
embarque la page locale (pas de chargement de page distante au démarrage).

## Anti-features déclarées

- `TetheredNet` : l'appli parle au serveur OpenTrafic (URL fixe) pour le
  partage du trafic. Le serveur est libre et auto-hébergeable (`site/worker.js`,
  outils Node `tools/selfhost/server.mjs`), mais l'URL n'est pas modifiable
  dans l'appli.
- `Tracking` : la position GPS, la vitesse et les signalements sont envoyés
  par défaut au serveur pour alimenter la carte de trafic.

## Mises à jour

L'APK distribué sur le site de l'auteur propose une mise à jour intégrée
(téléchargement de l'APK depuis le site, après accord de l'utilisateur, avec
la même clé de signature). Ce mécanisme est **désactivé dans la compilation
F-Droid** : `build-fdroid.sh` ajoute le fichier `assets/fdroid-build.txt`, et
`MainActivity.isFdroidBuild()` désactive alors `checkForUpdate()`. L'APK F-Droid
n'utilise ni `REQUEST_INSTALL_PACKAGES` ni le receveur de mise à jour
(permissions présentes dans le manifeste, inutilisées dans ce cas).

## Description

```
OpenTrafic : radars, trafic et itinéraires en France.

- Carte OpenStreetMap avec les radars fixes (data.gouv.fr) et les
  signalements des conducteurs (ralentissement, accident, obstacle, contrôle,
  route fermée).
- Vitesse réelle partagée entre téléphones et capteurs routiers de l'État
  (Bison Futé / DIR) pour voir où le trafic ralentit.
- Météo prévue à l'heure d'arrivée (pluie, neige, orages, brouillard).
- Itinéraires et alternatives (OSRM) avec temps de trajet estimé.
- Guidage vocal, mode tunnel (estimation courte sans GPS), relais Bluetooth
  entre téléphones sans réseau.
- Aucune publicité, aucun traceur, aucun compte.

Confidentialité : la position, la vitesse et les signalements sont envoyés au
serveur OpenTrafic pour le partage du trafic en temps réel. Les données
proviennent d'OpenStreetMap, data.gouv.fr, Bison Futé / DIR, OSRM, Nominatim
et Open-Meteo.
```

## Remarques pour la compilation

- Compilation sans Gradle : `aapt2`, `javac`, `d8`, `zipalign` (script
  `android-app/build-fdroid.sh`, JDK 17 ou plus récent).
- `prebuild` installe `platforms;android-34` et `build-tools;34.0.0`.
- Pas de dépendance propriétaire, pas de bibliothèque précompilée.
- L'APK F-Droid est signé par F-Droid : il ne s'installe pas par-dessus l'APK
  du site (clé différente). Désinstaller l'APK du site avant d'installer la
  version F-Droid.
