#!/usr/bin/env bash
set -eu
scratch=$(mktemp -d "$PWD/.acp-worktree-check.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
git init -q "$scratch/main"
git -C "$scratch/main" -c user.name=Fixture -c user.email=fixture@example.invalid commit -q --allow-empty -m Initial
git -C "$scratch/main" worktree add -q --detach "$scratch/linked"
git -C "$scratch/main" pack-refs --all
common=$(git -C "$scratch/linked" rev-parse --git-common-dir)
node --input-type=module - "$common" <<'NODE'
import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const common = process.argv[2];
const entries = ["objects", "refs", "logs", "packed-refs", "packed-refs.lock", "packed-refs.new"];
const invalid = [];
for (const entry of entries) {
  const path = join(common, entry);
  const stat = statSync(path, { throwIfNoEntry: false });
  const kind = stat?.isDirectory() ? "directory" : stat?.isFile() ? "file" : "missing";
  if (kind === "directory") accessSync(path, constants.X_OK);
  else invalid.push(entry);
  console.log(entry + ": " + kind);
}
assert.deepEqual(invalid, ["packed-refs", "packed-refs.lock", "packed-refs.new"]);
NODE

pnpm --filter @bb/agent-runtime generate:test-bridges
pnpm --filter @bb/host-daemon test src/runtime-manager.test.ts -t 'gives each thread its own storage folder'
pnpm --filter @bb/agent-runtime test src/runtime.command-contract.test.ts -t 'forwards additionalDirectories separately'
pnpm --filter @bb/provider-bridge-acp test src/bridge/bridge.test.ts -t 'forwards explicit additionalDirectories without git write roots|omits additionalDirectories when explicitly empty|rebuilds a restorable session when explicit additionalDirectories change'
