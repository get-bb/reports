#!/usr/bin/env bash
set -euo pipefail
checkout=$(cd -- "$1" && pwd -P)
fixture=$(mktemp -d "$checkout/.plugin-map-check.XXXXXX")
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture/plugin/src"
cat > "$fixture/plugin/package.json" <<'JSON'
{
  "name": "bb-plugin-map-fixture",
  "version": "1.0.0",
  "bb": {
    "name": "Map fixture",
    "description": "Exercise emitted source maps",
    "branding": { "icon": "Cpu" },
    "server": "./src/backend.ts",
    "host": "./src/worker.ts"
  }
}
JSON
printf '%s\n' 'export default () => "backend";' > "$fixture/plugin/src/backend.ts"
printf '%s\n' 'export default { side: "host" };' > "$fixture/plugin/src/worker.ts"
if ! env -u BB_CLI -u BB_APP_VERSION BB_CLI_REEXEC=1 BB_DATA_DIR="$fixture/data" node "$checkout/apps/cli/dist/index.js" plugin build "$fixture/plugin" >"$fixture/build.log" 2>&1; then
  cat "$fixture/build.log" >&2
  exit 2
fi
node --input-type=module - "$fixture/plugin" <<'JS'
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = process.argv[2];
for (const [artifact, entry] of [
  ["server.js.map", "src/backend.ts"],
  ["host.js.map", "src/worker.ts"],
]) {
  const mapPath = join(root, "dist", artifact);
  const { sources } = JSON.parse(readFileSync(mapPath, "utf8"));
  const resolved = sources.map((source) => resolve(dirname(mapPath), source));
  const expected = resolve(root, entry);
  const ok = resolved.includes(expected) && existsSync(expected);
  console.log(artifact + ": sources=" + JSON.stringify(sources)
    + " resolves to " + JSON.stringify(resolved.map((file) => relative(root, file)))
    + " [" + (ok ? "PASS" : "FAIL") + "]");
  if (!ok) process.exitCode = 1;
}
JS
