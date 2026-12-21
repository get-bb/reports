import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(process.argv[2] || ".");
const home = mkdtempSync(resolve(root, ".probe-"));
try {
  symlinkSync("/bin/cat", resolve(home, "cat"));
  symlinkSync("/usr/bin/uname", resolve(home, "uname"));
  const env = {
    HOME: home,
    PATH: home,
    PROBE: JSON.stringify({ hostId: "local-test", serverUrl: "https://fixture.invalid" }),
  };
  for (const args of [["--bootstrap-env", "PROBE"], ["--stop", "--host-id", "local-test"]]) {
    const result = spawnSync("/bin/sh", ["apps/server/src/assets/install-machine.sh", ...args],
      { cwd: root, encoding: "utf8", env });
    if (result.error) throw result.error;
    console.log(args[0], "exit", result.status);
    console.log(result.stderr.trimEnd());
    if (result.status !== 1 || !result.stderr.includes("node is not on PATH") ||
        result.stderr.includes("Usage:")) process.exitCode = 1;
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
