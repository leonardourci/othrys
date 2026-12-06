#!/usr/bin/env bash
set -euo pipefail

if [ "$(uname -s)" != Darwin ]; then
  echo 'Build and upload Android releases on the Mac holding the original signing key.' >&2
  exit 1
fi

mode=${1:-}
if [ "$mode" != --dry-run ] && [ "$mode" != --upload ]; then
  echo 'Usage: bash .agents/skills/ship-release/scripts/upload-android.sh --dry-run|--upload' >&2
  exit 1
fi

keystore="$HOME/.android/debug.keystore"
: "${ANDROID_HOME:?Set ANDROID_HOME to the local Android SDK}"
: "${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
apksigner="$ANDROID_HOME/build-tools/36.0.0/apksigner"
test -f "$keystore"
test -x "$apksigner"

if [ "$mode" = --upload ]; then
  tag="v$(node -p 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).version')"
  head_commit=$(git rev-parse HEAD)
  tag_commit=$(git rev-parse "refs/tags/$tag^{commit}")
  working_changes=$(git status --porcelain --untracked-files=normal)
  test "$head_commit" = "$tag_commit"
  test -z "$working_changes"
  gh-axi release view "$tag"
fi

export OTHRYS_ANDROID_KEYSTORE="$keystore"
export OTHRYS_ANDROID_STORE_PASSWORD=android
export OTHRYS_ANDROID_KEY_ALIAS=androiddebugkey
export OTHRYS_ANDROID_KEY_PASSWORD=android
pnpm shell:android

apk=shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk
certificate=$("$JAVA_HOME/bin/keytool" -exportcert -keystore "$keystore" -alias androiddebugkey -storepass android | shasum -a 256 | awk '{print $1}')
verified=$("$apksigner" verify --print-certs "$apk")
printf '%s\n' "$verified"
signer=$(printf '%s\n' "$verified" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')
if [ "$signer" != "$certificate" ]; then
  echo 'APK signing certificate does not match the original local key.' >&2
  exit 1
fi

if [ "$mode" = --upload ]; then
  asset="shells/mobile/android/app/build/outputs/apk/debug/Othrys-android.apk"
  cp "$apk" "$asset"
  gh-axi release upload "$tag" "$asset"
else
  echo 'Dry run: built and verified the APK; no upload.'
fi
