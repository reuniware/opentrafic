# Demande de fusion fdroiddata — OpenTrafic

Contenu prêt à coller pour une demande de fusion (« merge request ») vers
https://gitlab.com/fdroid/fdroiddata. Rien n'est poussé : toutes les actions
GitLab sont à faire par toi.

## Avant d'ouvrir la demande

1. Crée un « fork » de https://gitlab.com/fdroid/fdroiddata (le fork doit être
   public).
2. Crée une branche nommée `com.reuniware.opentrafic` dans ton fork (pas sur
   `master`, qui est protégée).
3. Dans cette branche, ajoute le fichier
   `metadata/com.reuniware.opentrafic.yml`.
   Son contenu est dans `fdroid/metadata/com.reuniware.opentrafic.yml`, sans
   les commentaires du haut du fichier et sans les commentaires dans
   `Builds:`. Version sans commentaire, prête à copier :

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

Le commit `14a57c68ae891e2f683bdc07aef5eb6d65bff59a` est le commit visé par
l'étiquette `v1.44` (étiquette annotée `17950cb4bafe05a890ab317629e6af6caf14bd6a`).
Le modèle de fdroiddata impose le hash complet dans `commit:`, pas le nom de
l'étiquette.

4. Message de commit conseillé :

```
New app: OpenTrafic (com.reuniware.opentrafic)
```

## Titre de la demande de fusion

```
New app: OpenTrafic
```

## Description de la demande de fusion

À coller dans la description (le modèle `Default.md` de fdroiddata est chargé
automatiquement ; ce texte le complète et le remplace) :

```markdown
## Abstract for new app inclusion

### Please introduce the functions and usage of your app in summary, and also attach some screenshots.

OpenTrafic gives real-time road traffic information in France on an
OpenStreetMap map, with no account, no ads and no tracker:

- Fixed speed cameras from the official French data.gouv.fr list (Ministry of
  the Interior).
- Driver reports: slowdown, accident, obstacle, police check, road closed,
  roadworks.
- Real speed shared between phones and French road sensors (Bison Futé / DIR).
- Routes and alternatives (OSRM), travel time, arrival time, weather forecast.
- Voice guidance, tunnel mode, Bluetooth relay between phones without network.

The Android app is a local WebView page: no remote page is loaded at start.
It sends the GPS position, speed and reports to the OpenTrafic server to share
traffic in real time. The app is written in plain JavaScript and Java, with no
third-party library, no Google service and no proprietary dependency.

Screenshots, icon, texts and changelog are in the upstream repo under
`fastlane/metadata/android/` (en-US and fr-FR, 4 phone screenshots 412x915,
512x512 icon, changelog 45).

Related RFP issue: https://gitlab.com/fdroid/rfp/-/issues/5140
Closes rfp#5140

### Please elaborate why you wrote this app. Please highlight the unique functions it provides over other similar apps in F-Droid.

OpenTrafic is aimed at drivers in France. It shows the official fixed speed
camera list, driver reports, real speed from phones and road sensors, and
routes, with free and self-hostable services only. It needs no API key and no
paid service, and it works with a local page inside the Android app.

## Checklist

### Policy

* [x] The app complies with the inclusion policy. The app is new (first public
  release in 2026); it is actively maintained by its author.
* [x] The original app author has been notified (and does not oppose the
  inclusion). I am the author.
* [x] The upstream repo has a Fastlane structure: `fastlane/metadata/android/`
  with en-US and fr-FR (title, short and full description, changelog 45,
  images, 512x512 icon, 4 phone screenshots).

### Docs

* [x] I read CONTRIBUTING.md.
* [x] The metadata follows the templates.
* [x] I read the Build Metadata Reference.
* [x] I read the Quick Start Guide.

### Merge Request Setup

* [x] Title follows "New app: app name" format.
* [x] The fork is public and the branch `com.reuniware.opentrafic` is not
  protected.
* [x] All related fdroiddata and RFP issues are referenced (rfp#5140).
* [x] One app in one MR.

### Metadata

* [x] File is `metadata/com.reuniware.opentrafic.yml`.
* [x] Valid YAML, LF line endings.
* [x] No summary, description, changelog or images added in this MR: they are
  in the upstream repo.
* [x] Releases are tagged (`v1.44`). Auto update is not enabled yet
  (`AutoUpdateMode: None`, `UpdateCheckMode: Tags`): please tell me if
  `AutoUpdateMode: Version` is preferred.
* [x] There is an issue tracker and author contact
  (https://github.com/reuniware/opentrafic/issues).
* [x] `AuthorName` is set (OpenTrafic).
* [x] No external repo, no submodule, no srclib.
* [ ] Reproducible builds: not enabled yet. The build is a simple script
  (`android-app/build-fdroid.sh`: aapt2, javac, d8, zipalign) without Gradle,
  so the APK is signed with the F-Droid key for now.
* [x] No ABI split: the APK is about 385 KB.
* [x] Only the latest version (1.44, code 45) is in the metadata.
* [x] No disabled version.
* [x] `commit` is the full hash `14a57c68ae891e2f683bdc07aef5eb6d65bff59a`
  (the commit pointed to by the tag `v1.44`).
* [x] Categories: `Navigation`.

### Pipeline

* [ ] Pipelines: to check after opening the MR (pipeline on the fork, reports
  tab).
* [ ] Warnings and errors in the Reports tab: to check and fix after opening.

/label ~"New App"
```

## Après l'ouverture

- Regarde l'onglet « Pipelines » et l'onglet « Reports » de la demande de
  fusion. Si un avertissement apparaît, corrige la fiche dans la branche : la
  demande de fusion se met à jour toute seule.
- Ne coche pas les cases « Pipeline » avant d'avoir vu la pipeline passer.
- Réponds aux questions du relecteur dans la demande de fusion, et garde
  l'issue RFP #5140 à jour.
