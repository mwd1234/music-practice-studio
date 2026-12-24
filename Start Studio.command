#!/bin/sh
# Finder's working directory is usually the user's home directory.
CDPATH= cd -P -- "$(dirname "$0")" || exit 1
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH
runtime=node
if [ -f ./runtime/node ]; then runtime=./runtime/node; fi

if ! "$runtime" -e "process.exit(parseInt(process.versions.node, 10) >= 20 ? 0 : 1)"; then
  echo 'Music Practice Studio needs Node.js 20 or later.'
  echo 'Unzip the full download for your Mac, or install the LTS version from https://nodejs.org/ and try again.'
  exit 1
fi
if [ "$1" = scanner ]; then exec "$runtime" scripts/setup-scanner.mjs; fi
exec "$runtime" scripts/launch.mjs
