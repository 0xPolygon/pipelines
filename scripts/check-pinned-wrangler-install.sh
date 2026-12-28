#!/usr/bin/env bash
# Checks an install of the wrangler package the static deploy workflow pins:
# the wrangler installed is the pinned version, and none of the sharp packages
# that the package's overrides leave out of the install is present (they ship
# native binaries the deploy never uses).
#
# Run after `pnpm install --frozen-lockfile` in that directory.
# Usage: bash scripts/check-pinned-wrangler-install.sh [package-dir]
set -euo pipefail

DIR="${1:-.github/actions/static-deploy-guard/wrangler}"
FAIL=0

pinned="$(node -p 'require(process.argv[1]).dependencies.wrangler' "$(cd "$DIR" && pwd)/package.json")"
installed="$(node -p 'require(process.argv[1]).version' "$(cd "$DIR" && pwd)/node_modules/wrangler/package.json")"
if [ "$installed" = "$pinned" ]; then
  echo "PASS: wrangler $installed is the pinned version"
else
  echo "FAIL: wrangler $installed is installed, the pin is $pinned"
  FAIL=1
fi

excluded="$(find "$DIR/node_modules/.pnpm" -mindepth 1 -maxdepth 1 \( -name 'sharp@*' -o -name '@img+*' \) -print)"
if [ -z "$excluded" ]; then
  echo "PASS: no sharp or @img package is installed"
else
  echo "FAIL: excluded packages are installed:"
  echo "$excluded"
  FAIL=1
fi

exit "$FAIL"
