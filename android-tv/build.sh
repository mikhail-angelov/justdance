#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
sdk=${ANDROID_HOME:-"$HOME/Library/Android/sdk"}
platform=${ANDROID_JAR:-"$sdk/platforms/android-34/android.jar"}
export PATH="${BUILD_TOOLS:-$sdk/build-tools/34.0.0}:$PATH"
out=../local/android-tv
mode=${1:-site}
if [[ $mode == release ]]; then
  for key in KEYSTORE_BASE64 KEYSTORE_PASSWORD KEY_ALIAS KEY_PASSWORD; do
    if [[ -z ${!key:-} ]]; then
      echo "Missing $key" >&2
      exit 1
    fi
    export -n "$key"
  done
  out=$out/release
fi
mkdir -p "$out"
tmp=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/move-tv.XXXXXX")
trap 'rm -r "$tmp"' EXIT
src="$tmp/src/com/bconf/move/tv"
mkdir -p "$src"
cp Launch.java Startup.java "$src/"
cp AndroidManifest.xml "$tmp/"
case $mode in
  site|release|check) name=MOVE ;;
  lab)
    name=MOVE-lab
    sed -e 's|https://justdance.bconf.com/|http://localhost:3000/|' Launch.java > "$src/Launch.java"
    sed -e 's/usesCleartextTraffic="false"/usesCleartextTraffic="true"/' AndroidManifest.xml > "$tmp/AndroidManifest.xml"
    ;;
  *) echo "Usage: $0 [check|site|lab|release]" >&2; exit 1 ;;
esac
mkdir "$tmp/classes"
javac --release 8 -encoding UTF-8 -cp "$platform" -d "$tmp/classes" "$src"/*.java
if [[ $mode == check ]]; then
  cp -R res "$tmp/"
  "$sdk/cmdline-tools/latest/bin/lint" --exitcode --quiet --sources "$tmp/src" --classpath "$tmp/classes" "$tmp"
  javac --release 8 -cp "$tmp/classes" -d "$tmp/classes" test/StartupTest.java
  java -cp "$tmp/classes" com.bconf.move.tv.StartupTest
  exit
fi
d8 --min-api 23 --lib "$platform" --output "$tmp" "$tmp"/classes/com/bconf/move/tv/*.class
aapt2 compile --dir res -o "$tmp/res.zip"
aapt2 link -I "$platform" --manifest "$tmp/AndroidManifest.xml" -o "$tmp/base.apk" "$tmp/res.zip"
(cd "$tmp" && zip -q base.apk classes.dex)
zipalign -f 4 "$tmp/base.apk" "$tmp/aligned.apk"
if [[ $mode == release ]]; then
  printf '%s' "$KEYSTORE_BASE64" | base64 --decode > "$tmp/release.p12"
  unset KEYSTORE_BASE64
  KEYSTORE_PASSWORD="$KEYSTORE_PASSWORD" KEY_PASSWORD="$KEY_PASSWORD" \
  apksigner sign --ks "$tmp/release.p12" --ks-key-alias "$KEY_ALIAS" \
    --ks-pass env:KEYSTORE_PASSWORD --key-pass env:KEY_PASSWORD \
    --out "$tmp/signed.apk" "$tmp/aligned.apk"
  unset KEYSTORE_PASSWORD KEY_PASSWORD KEY_ALIAS
  fingerprint=$(apksigner verify --print-certs "$tmp/signed.apk" | awk '/certificate SHA-256 digest:/ {print $NF}')
  if [[ $fingerprint != 7db0970fcd38217bda532563e02803e90c992910a55f2a7bc37bfb9ca9d58d01 ]]; then
    echo "Unexpected Android TV signing certificate" >&2
    exit 1
  fi
  mv "$tmp/signed.apk" "$out/$name.apk"
else
  apksigner sign --ks "$HOME/.android/debug.keystore" --ks-pass pass:android --out "$out/$name.apk" "$tmp/aligned.apk"
  apksigner verify "$out/$name.apk"
fi
