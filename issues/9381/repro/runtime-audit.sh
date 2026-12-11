#!/usr/bin/env bash
# Read-only runtime inventory; no bb process or HTTP test endpoint is started.
set -euo pipefail
printf 'BB base: %s\n' "$(git rev-parse HEAD)"
for ref in desktop-v0.51.0 desktop-v0.52.0 HEAD; do
  electron="$(git show "$ref:apps/desktop/package.json" | jq -er '.devDependencies.electron')"
  node_tag="$(curl -fsSL --max-time 20 "https://raw.githubusercontent.com/electron/electron/v$electron/DEPS" \
    | awk -F"'" '/node_version.*:$/ && !found { getline; print $2; found=1 }')"
  [[ "$node_tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
  undici="$(curl -fsSL --max-time 20 "https://raw.githubusercontent.com/nodejs/node/$node_tag/deps/undici/src/package.json" | jq -er .version)"
  printf '%-20s Electron %-8s Node %-10s Undici %s\n' "$ref" "$electron" "$node_tag" "$undici"
done
