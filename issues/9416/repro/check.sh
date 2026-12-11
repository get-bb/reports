#!/usr/bin/env bash
set -euo pipefail
git rev-parse HEAD
node --version
pnpm --filter @bb/connect test src/relay.test.ts src/worker.test.ts -t 'tunnel drops|no tunnel is connected|gate transport selection|streams the origin response'
pnpm --filter bb-plugin-connect test src/tunnel-lifecycle.test.ts
pnpm --filter @bb/tunnel-client test
