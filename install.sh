#!/bin/sh
# Installs Othrys, or finishes an installation that stopped halfway. Run it again whenever you like.
#
#   curl -fsSL https://github.com/leonardourci/othrys/releases/latest/download/install.sh | sh
#
# It gets the source, takes the server built for that release, puts the `othrys` command in ~/.local/bin
# and starts Othrys at login. Everything stays in your home folder, and nothing needs sudo.
set -eu

# A published release has its version here. Without one, the script builds what is on main, or the clone it lies in.
RELEASE=

REPOSITORY=https://github.com/leonardourci/othrys
FOLDER=${OTHRYS_SOURCE:-$HOME/.local/share/othrys/source}
PNPM=pnpm@11

stop() {
  echo "$1" >&2
  exit 1
}

packages() {
  CI=true npx --yes "$PNPM" install --frozen-lockfile --silent "$@" </dev/null ||
    stop 'The packages of Othrys could not be installed. Check your connection, then run this again.'
}

# Unpacks beside its place first, so a cut download never looks like a finished one.
download_server() {
  rm -rf .server
  mkdir .server
  curl -fsSL -o .server/server.tar.gz "$REPOSITORY/releases/download/$RELEASE/othrys-server-$RELEASE.tar.gz" || return 1
  tar -xzf .server/server.tar.gz -C .server || return 1
  rm -rf dist
  mv .server/dist dist
  rm -rf .server
}

command -v git >/dev/null 2>&1 ||
  stop 'Othrys needs Git. Install it from https://git-scm.com, then run this again.'

node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 13 ? 0 : 1)' 2>/dev/null ||
  stop 'Othrys needs Node 22.13 or newer. Install it from https://nodejs.org, then run this again.'

here=$(dirname "$0")
if [ -f "$here/install.sh" ] && [ -f "$here/apps/server/cli/othrys.ts" ]; then
  FOLDER=$(cd "$here" && pwd)
elif [ ! -d "$FOLDER/.git" ]; then
  echo "Getting Othrys ${RELEASE:-from main} into $FOLDER"
  git -c advice.detachedHead=false clone --quiet --single-branch --branch "${RELEASE:-main}" "$REPOSITORY.git" "$FOLDER" ||
    stop 'Git could not get Othrys. Check your connection, then run this again.'
fi

cd "$FOLDER"

if [ -z "$RELEASE" ]; then
  echo 'Building Othrys'
  packages
  npx --yes "$PNPM" --silent run build </dev/null ||
    stop "Othrys could not be built. $FOLDER/dist/build.log says why."
# Once it is there, Othrys upgrades itself, so a second run leaves it as it is.
elif [ ! -f dist/cli/othrys.js ]; then
  echo 'Downloading the server'
  packages --prod --ignore-scripts
  download_server ||
    stop 'The server of Othrys could not be downloaded. Check your connection, then run this again.'
fi

node dist/cli/othrys.js setup ||
  stop "Othrys is ready but could not start by itself. Start it with: node $FOLDER/dist/cli/othrys.js serve"
