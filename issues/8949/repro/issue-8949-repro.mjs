import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";

assert.equal(process.platform, "linux", "This diagnostic simulates win32 on Linux");
const cwd = await mkdtemp(fileURLToPath(new URL("./launch-probe-", import.meta.url)));
const savedPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const savedCwd = process.cwd();
const savedSpawn = ChildProcess.prototype.spawn;
const savedDelimiter = path.delimiter;
const launches = [];

try {
  const shim = join(cwd, "npm.cmd");
  // Marker for executable discovery only. The batch file is never executed.
  await writeFile(shim, "@exit /b 1\r\n", { mode: 0o755 });
  const env = { PATH: cwd, PATHEXT: ".CMD", USERPROFILE: cwd };
  Object.defineProperty(process, "platform", { value: "win32" });
  path.delimiter = ";";
  process.chdir(cwd);
  ChildProcess.prototype.spawn = function (options) {
    assert.match(options.file, /(?:^|[\\/])cmd\.exe$/i);
    assert(options.args.at(-1).includes("npm.cmd"));
    launches.push({
      command: options.file.split(/[\\/]/).at(-1),
      windowsHide: options.windowsHide,
      windowsVerbatimArguments: options.windowsVerbatimArguments,
      detached: options.detached ?? false,
      stdio: options.stdio,
    });
    // Run a harmless Linux child with the same pipes, not the simulated cmd.exe.
    const source = options.args.at(-1).includes("prefix")
      ? "console.log(process.cwd())"
      : "process.exit(1)";
    return savedSpawn.call(this, {
      ...options,
      file: process.execPath,
      args: [process.execPath, "-e", source],
    });
  };

  const { probeNpmGlobalPackage } = await import(
    "../packages/provider-bridge-protocol/src/bridge-kit/provider-maintenance-kit.ts"
  );
  const { spawnManagedProcess } = await import(
    "../packages/process-utils/src/managed-process.ts"
  );
  assert.deepEqual(await probeNpmGlobalPackage("bb-not-installed-fixture", env), {
    npmBin: cwd,
    npmGlobalPackageVersion: null,
  });
  const { child } = spawnManagedProcess({
    command: shim,
    args: ["--version"],
    cwd,
    env,
  });
  assert.equal(await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  }), 1);

  assert.equal(launches.length, 3);
  for (const [index, launch] of launches.entries()) {
    const name = ["npm prefix probe", "npm list probe", "managed provider child"][index];
    console.log(name + ": " + JSON.stringify(launch));
    assert.equal(launch.windowsHide, true);
    assert.equal(launch.windowsVerbatimArguments, true);
    assert.equal(launch.detached, false);
  }
} finally {
  ChildProcess.prototype.spawn = savedSpawn;
  Object.defineProperty(process, "platform", savedPlatform);
  path.delimiter = savedDelimiter;
  process.chdir(savedCwd);
  await rm(cwd, { recursive: true, force: true });
}
