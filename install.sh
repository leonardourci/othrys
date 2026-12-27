#!/bin/sh
# Installs Othrys, or finishes an installation that stopped halfway. Run it again whenever you like.
#
#   curl -fsSL https://raw.githubusercontent.com/leonardourci/othrys/main/install.sh | sh
#
# It gets the source, builds it, puts the `othrys` command in ~/.local/bin and starts Othrys at login.
# Everything stays in your home folder, and nothing needs sudo.
set -eu

SOURCE=https://github.com/leonardourci/othrys.git
FOLDER=${OTHRYS_SOURCE:-$HOME/.local/share/othrys/source}
PNPM=pnpm@11

stop() {
  echo "$1" >&2
  exit 1
}

command -v git >/dev/null 2>&1 ||
  stop 'Othrys needs Git. Install it from https://git-scm.com, then run this again.'

node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 13 ? 0 : 1)' 2>/dev/null ||
  stop 'Othrys needs Node 22.13 or newer. Install it from https://nodejs.org, then run this again.'

# Started from a clone, it installs that clone.
here=$(dirname "$0")
if [ -f "$here/install.sh" ] && [ -f "$here/apps/server/cli/othrys.ts" ]; then
  FOLDER=$(cd "$here" && pwd)
elif [ ! -d "$FOLDER/.git" ]; then
  echo "Getting Othrys into $FOLDER"
  git clone --quiet --single-branch "$SOURCE" "$FOLDER" ||
    stop "Git could not get Othrys. Check your connection, then run this again."
fi

cd "$FOLDER"
echo 'Building Othrys'
CI=true npx --yes "$PNPM" install --frozen-lockfile --silent </dev/null ||
  stop "The packages of Othrys could not be installed. Check your connection, then run this again."
npx --yes "$PNPM" --silent run build </dev/null ||
  stop "Othrys could not be built. $FOLDER/dist/build.log says why."

node dist/cli/othrys.js setup ||
  stop "Othrys is built but could not start by itself. Start it with: node $FOLDER/dist/cli/othrys.js serve"
