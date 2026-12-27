# Soumission F-Droid — étapes restantes

F-Droid n'accepte que des applis dont le code source est public. Le dépôt
public est `https://github.com/reuniware/opentrafic` (fait). La demande d'inclusion
est ouverte : https://gitlab.com/fdroid/rfp/-/issues/5140 (demande n° 5140).
Voici l'historique des étapes, dans l'ordre.

## 1. Créer le dépôt public

1. Créez un dépôt vide (GitHub, GitLab ou Codeberg), (fait : `https://github.com/reuniware/opentrafic`).
2. Générez l'arborescence propre à publier :

   ```
   bash tools/export-fdroid.sh /tmp/opentrafic
   ```

   Le dossier contient le code de l'appli, le site, la licence, le README et
   `fdroid/`. Il exclut `waze_*`, `tools/` (JDK, SDK), `shots/`, la clé de
   signature, l'APK signé et `site/site-id.txt`.
3. Vérifiez que rien de privé ne s'y trouve, puis poussez :

   ```
   cd /tmp/opentrafic
   git init && git add . && git commit -m "OpenTrafic 1.30"
   git remote add origin https://github.com/reuniware/opentrafic.git
   git push -u origin main
   ```

4. Le dépôt est `https://github.com/reuniware/opentrafic`.
5. La version 1.44 (code 45) est portée par l'étiquette `v1.44` sur GitHub
   (`refs/tags/v1.44` = `17950cb4…`, étiquette annotée) qui pointe sur le commit
   `14a57c68ae891e2f683bdc07aef5eb6d65bff59a`. Ce hash complet est dans
   `commit:` de la fiche (fdroiddata exige le hash, pas le nom de l'étiquette).
6. Les métadonnées Fastlane (textes en-US et fr-FR, captures, icône, changelog)
   sont dans `fastlane/metadata/android/` du dépôt public.

## 2. Demander l'inclusion

- **Voie recommandée** : demande de fusion sur
  https://gitlab.com/fdroid/fdroiddata avec le fichier
  `fdroid/metadata/com.reuniware.opentrafic.yml` placé dans `metadata/`.
  Contenu prêt à coller (titre, description, cases à cocher) :
  `fdroid/MR-fdroiddata.md`.
- **Voie simple** : ouvrir une « issue » sur https://gitlab.com/fdroid/rfp/-/issues
  et coller le contenu de `fdroid/RFP.md`.

Il faut un compte GitLab (gratuit pour les deux voies). La revue prend
généralement plusieurs semaines.

## 3. Points connus, à expliquer dans la demande

- Anti-features déclarées : `TetheredNet` (serveur OpenTrafic à URL fixe) et
  `Tracking` (position envoyée par défaut).
- La mise à jour intégrée de l'APK du site est désactivée dans la compilation
  F-Droid (`build-fdroid.sh` → `assets/fdroid-build.txt` →
  `MainActivity.isFdroidBuild()`).
- F-Droid signe l'APK avec sa clé : l'utilisateur d'un APK du site devra
  désinstaller l'appli avant d'installer la version F-Droid (et inversement).
- Les tuiles `tile.openstreetmap.org` sont soumises à la politique d'usage
  OSM ; si F-Droid le demande, on peut prévoir un autre fournisseur de tuiles.
