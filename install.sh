#!/bin/sh
# Installs Othrys, or finishes an installation that stopped halfway. Run it again whenever you like.
#
#   curl -fsSL https://github.com/leonardourci/othrys/releases/latest/download/install.sh | sh
#
# It gets the source, takes the server built for that release, puts the `othrys` command in ~/.local/bin
# and starts Othrys at login. Everything stays in your home folder, and nothing needs sudo.
set -eu

# KEEP: scripts/desktop/release-manifests.ts fills in this line, which must stay exactly `RELEASE=` until then.
RELEASE=

REPOSITORY=https://github.com/leonardourci/othrys
FOLDER=${OTHRYS_SOURCE:-$HOME/.local/share/othrys/source}
PNPM=pnpm@11

stop() {
  echo "$1" >&2
  exit 1
}

check_computer() {
  command -v git >/dev/null 2>&1 ||
    stop 'Othrys needs Git. Install it from https://git-scm.com, then run this again.'

  node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 13 ? 0 : 1)' 2>/dev/null ||
    stop 'Othrys needs Node 22.13 or newer. Install it from https://nodejs.org, then run this again.'
}

get_source() {
  echo "Getting Othrys ${RELEASE:-from main} into $FOLDER"
  git -c advice.detachedHead=false clone --quiet --single-branch --branch "${RELEASE:-main}" "$REPOSITORY.git" "$FOLDER" ||
    stop 'Git could not get Othrys. Check your connection, then run this again.'
}

packages() {
  CI=true npx --yes "$PNPM" install --frozen-lockfile --silent "$@" </dev/null ||
    stop 'The packages of Othrys could not be installed. Check your connection, then run this again.'
}

build() {
  echo 'Building Othrys'
  packages
  npx --yes "$PNPM" --silent run build </dev/null ||
    stop "Othrys could not be built. $FOLDER/dist/build.log says why."
}

# An installation that stopped halfway may hold the source of an older release.
move_source_to_release() {
  if [ -n "$(git status --porcelain --untracked-files=no)" ] || ! git describe --tags --exact-match HEAD >/dev/null 2>&1; then
    stop "The source in $FOLDER was changed, so it stays as it is. Move that folder away, then run this again."
  fi

  git fetch --quiet --force origin "refs/tags/$RELEASE:refs/tags/$RELEASE" ||
    stop 'Git could not get Othrys. Check your connection, then run this again.'
  git -c advice.detachedHead=false checkout --quiet "$RELEASE"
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

install_release() {
  [ -e "$FOLDER/.git" ] || get_source
  cd "$FOLDER"

  if [ -f dist/cli/othrys.js ]; then
    echo "Othrys $(node dist/cli/othrys.js --version) is already installed and stays as it is. It updates itself: press Upgrade in Settings, About."

    return
  fi

  move_source_to_release
  echo 'Downloading the server'
  packages --prod --ignore-scripts
  download_server ||
    stop 'The server of Othrys could not be downloaded. Check your connection, then run this again.'
}

# Without a release, the script builds the clone it lies in, or what is on main.
install_source() {
  here=$(dirname "$0")

  if [ -f "$here/install.sh" ] && [ -f "$here/apps/server/cli/othrys.ts" ]; then
    FOLDER=$(cd "$here" && pwd)
  elif [ ! -e "$FOLDER/.git" ]; then
    get_source
  fi

  cd "$FOLDER"
  build
}

main() {
  check_computer

  if [ -n "$RELEASE" ]; then
    install_release
  else
    install_source
  fi

  node dist/cli/othrys.js setup ||
    stop "Othrys is ready but could not start by itself. Start it with: node $FOLDER/dist/cli/othrys.js serve"
}

# KEEP: the last line starts everything, so a download that is cut off runs nothing.
main
