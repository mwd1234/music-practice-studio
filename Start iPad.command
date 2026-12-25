#!/bin/sh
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
# Packaging checks must never start a tunnel.
if [ "$STUDIO_SMOKE" = 1 ]; then exec "$runtime" --check scripts/ipad.mjs; fi
if ! "$runtime" scripts/ipad.mjs --open; then
  if [ -t 0 ]; then
    printf '\nPress Return to close this window. '
    read -r answer
  fi
  exit 1
fi
