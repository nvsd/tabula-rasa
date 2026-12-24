#!/bin/sh
# Builds dashboard/dist. Doomed is not on npm under its own name, so this uses a copy of its repository:
#   git clone https://github.com/builtbyfriends/doomed ../doomed && (cd ../doomed && bun install)
# Needs Bun 1.5 or newer. Set DOOMED_DIR when the copy is somewhere else.
set -e
cd "$(dirname "$0")/../dashboard"
doomed="$(cd "${DOOMED_DIR:-../../doomed}" && pwd)/packages/doomed"
mkdir -p node_modules && ln -sfn "$doomed" node_modules/doomed
[ "$1" = check ] && exec bun "$doomed/cli/index.ts" check
exec bun "$doomed/cli/index.ts" web --out dist
