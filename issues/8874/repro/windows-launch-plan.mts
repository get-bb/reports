import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path, { join } from "node:path";

// Exercise bb's and its pinned dependencies' Windows selection branches.
// Keep the Linux filesystem and intercept the Node launch boundary: no shell runs.
assert.equal(process.platform, "linux");
const root = mkdtempSync(join(tmpdir(), "bb acp plan-"));
const command = "bb-probe-acp-shim";
const shim = join(root, command + ".cmd");
const starts = [];
const platform = Object.getOwnPropertyDescriptor(process, "platform");
const { spawn, execFile } = childProcess;
const { delimiter } = path;
try {
  writeFileSync(join(root, command), "#!/bin/sh\nexit 91\n");
  writeFileSync(shim, "@echo off\r\n");
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  path.delimiter = ";";
  childProcess.spawn = (...args) => {
    starts.push(["spawn", ...args]);
    return new EventEmitter();
  };
  childProcess.execFile = (...args) => {
    starts.push(["exec", ...args]);
    return new EventEmitter();
  };
  syncBuiltinESMExports();

  const { spawnHostProcess, execHostFileCallback } = await import("./host-process.ts");
  const options = { cwd: root, env: { Path: root, PATHEXT: ".cmd" } };
  spawnHostProcess(command, ["acp"], options);
  execHostFileCallback(command, ["--version"], { ...options, encoding: "utf8" }, () => {});
  assert.equal(starts.length, 2);
  for (const [i, label, arg] of [[0, "catalog spawn", "acp"], [1, "version probe", "--version"]]) {
    const [, file, args, options] = starts[i];
    assert.match(file, /(?:^|[\\/])cmd\.exe$/iu);
    assert.ok(args.includes("/c"));
    assert.ok(args.at(-1).includes(command + ".cmd"), args.at(-1));
    assert.ok(args.at(-1).includes(arg), args.at(-1));
    assert.equal(options.windowsVerbatimArguments, true);
    console.log(label + ": cmd.exe /c; resolved .cmd shim; verbatim arguments");
  }
} finally {
  Object.defineProperty(process, "platform", platform);
  Object.assign(childProcess, { spawn, execFile });
  path.delimiter = delimiter;
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
}
