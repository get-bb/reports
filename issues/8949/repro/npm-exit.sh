set -eu
d=$(mktemp -d ./tests/npm-probe-XXXXXX)
trap 'rm -r "$d"' EXIT
cli=packages/process-utils/node_modules/npm/bin/npm-cli.js
mkdir -p "$d/prefix/lib/node_modules"
node "$cli" --version
code=0
node "$cli" --prefix "$d/prefix" --cache "$d/cache" --offline list -g bb-not-installed-fixture --depth=0 --json || code=$?
printf 'absent package exit=%s\n' "$code"
test "$code" -eq 1
mkdir "$d/prefix/lib/node_modules/bb-not-installed-fixture"
printf '%s\n' '{"name":"bb-not-installed-fixture","version":"1.0.0"}' > "$d/prefix/lib/node_modules/bb-not-installed-fixture/package.json"
node "$cli" --prefix "$d/prefix" --cache "$d/cache" --offline list -g bb-not-installed-fixture --depth=0 --json
printf 'present package exit=0\n'
