#!/usr/bin/env bash
set -euo pipefail

if [ "$(uname -s)" != Darwin ]; then
  echo 'Build and upload Android releases on the Mac holding the original signing key.' >&2
  exit 1
fi

mode=${1:-}
if [[ $# -ne 1 || ( "$mode" != --dry-run && "$mode" != --upload ) ]]; then
  echo 'Usage: bash .agents/skills/ship-release/scripts/upload-android.sh --dry-run|--upload' >&2
  exit 1
fi

repository=leonardourci/othrys
certificate=7e7b8692da5cba0126fc43d16676d47c87db1b43de6d7b19532fd8763a58fdbf
keystore="$HOME/.android/debug.keystore"
: "${ANDROID_HOME:?Set ANDROID_HOME to the local Android SDK}"
: "${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
apksigner="$ANDROID_HOME/build-tools/36.0.0/apksigner"
test -f "$keystore"
test -x "$apksigner"

version=$(node -p 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).version')

check_checkout() {
  current_commit=$(git rev-parse HEAD)
  working_changes=$(git status --porcelain --untracked-files=normal)
  test "$current_commit" = "$head_commit"
  test -z "$working_changes"
}

if [ "$mode" = --upload ]; then
  tag="v$version"
  head_commit=$(git rev-parse HEAD)
  tag_commit=$(git rev-parse "refs/tags/$tag^{commit}")
  test "$head_commit" = "$tag_commit"
  check_checkout
  published_commit=$(git ls-remote --exit-code "https://github.com/$repository.git" "refs/tags/$tag" | cut -f1)
  test "$head_commit" = "$published_commit"
  gh-axi release view "$tag" --repo "$repository"
fi

export OTHRYS_ANDROID_KEYSTORE="$keystore"
export OTHRYS_ANDROID_STORE_PASSWORD=android
export OTHRYS_ANDROID_KEY_ALIAS=androiddebugkey
export OTHRYS_ANDROID_KEY_PASSWORD=android
pnpm shell:android

staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
asset="$staging/Othrys-$version-android.apk"
cp shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk "$asset"
verified=$("$apksigner" verify --print-certs "$asset")
printf '%s\n' "$verified"
signer=$(printf '%s\n' "$verified" | sed -n 's/^Signer #[0-9][0-9]* certificate SHA-256 digest: //p')
if [ "$signer" != "$certificate" ]; then
  echo 'APK signing certificate does not match the original local key.' >&2
  exit 1
fi

if [ "$mode" = --upload ]; then
  check_checkout
  gh-axi release upload "$tag" "$asset" --repo "$repository"
else
  echo 'Dry run: built and verified the APK; no upload.'
fi
