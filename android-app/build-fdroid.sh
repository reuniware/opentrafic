#!/bin/bash
# Construit l'APK non signé pour F-Droid (aapt2 + javac + d8 + zipalign).
# F-Droid signe l'APK lui-même : aucune clé n'est utilisée ici.
# Prérequis : ANDROID_HOME (ou ANDROID_SDK_ROOT) avec build-tools 34.0.0 et
# platforms/android-34 (sinon les dernières versions installées), et java/javac dans le PATH.
# Le fichier assets/fdroid-build.txt désactive la mise à jour intégrée de l'appli
# (F-Droid met à jour l'appli, et son APK a une autre clé de signature).
set -e
APP="$(cd "$(dirname "$0")" && pwd)"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$SDK" ]; then echo "ANDROID_HOME ou ANDROID_SDK_ROOT manquant" >&2; exit 1; fi
BT="$SDK/build-tools/34.0.0"
[ -x "$BT/aapt2" ] || BT="$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)"
AJ="$SDK/platforms/android-34/android.jar"
[ -f "$AJ" ] || AJ="$(ls -d "$SDK"/platforms/android-* | sort -V | tail -1)/android.jar"
echo "build-tools: $BT"
echo "android.jar: $AJ"

cd "$APP"
rm -rf build-fdroid
mkdir -p build-fdroid/classes build-fdroid/dex build-fdroid/assets

echo "[1/4] aapt2 compile + link"
cp -r app/src/main/assets/. build-fdroid/assets/
echo "APK F-Droid : la mise a jour integree est desactivee." > build-fdroid/assets/fdroid-build.txt
"$BT/aapt2" compile --dir app/src/main/res -o build-fdroid/res.zip
"$BT/aapt2" link -I "$AJ" \
  --manifest app/src/main/AndroidManifest.xml \
  -A build-fdroid/assets \
  -o build-fdroid/base.apk \
  --min-sdk-version 24 --target-sdk-version 34 \
  build-fdroid/res.zip

echo "[2/4] javac + d8"
javac -source 8 -target 8 -encoding UTF-8 -classpath "$AJ" -d build-fdroid/classes \
  $(find app/src/main/java -name '*.java')
"$BT/d8" --lib "$AJ" --min-api 24 --output build-fdroid/dex $(find build-fdroid/classes -name '*.class')

echo "[3/4] package + zipalign"
cp build-fdroid/base.apk build-fdroid/unsigned.apk
(cd build-fdroid/dex && zip -q -j "$APP/build-fdroid/unsigned.apk" classes*.dex)
"$BT/zipalign" -f 4 build-fdroid/unsigned.apk build-fdroid/OpenTrafic-unsigned.apk

echo "[4/4] vérifications"
"$BT/aapt2" dump badging build-fdroid/OpenTrafic-unsigned.apk | head -3
unzip -l build-fdroid/OpenTrafic-unsigned.apk | grep -E "fdroid-build.txt|classes.dex"
ls -l build-fdroid/OpenTrafic-unsigned.apk
echo BUILD_FDROID_DONE
