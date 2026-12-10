import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const defaultUrl = "http://127.0.0.1:38886";
const alternateUrl = `http://127.0.0.1:${process.argv[2] ?? "45137"}`;
const scratch = mkdtempSync(join(tmpdir(), "bb-cli-routing-repro-"));
const env = {
  PATH: process.env.PATH,
  HOME: scratch,
  NODE_ENV: "production",
  BB_CLI_ERROR_LOG: "0",
  BB_DATA_DIR: join(scratch, "alternate-data"),
};

// Replace transport only: CLI endpoint selection, command dispatch, SDK, and output are real.
// No requests can leave this fixture, and neither URL needs a live listener.
const preloadSource = `
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const inventories = {
    [${JSON.stringify(defaultUrl)}]: ["default-a", "default-b"],
    [${JSON.stringify(alternateUrl)}]: ["alternate-a"],
  };
  const names = inventories[url.origin];
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (!names || method !== "GET") throw new Error("Unexpected request: " + method + " " + url);
  if (url.pathname === "/api/v1/plugins/contributions") {
    return Response.json({ cliCommands: [] });
  }
  if (url.pathname !== "/api/v1/hosts") throw new Error("Unexpected path: " + url);
  return Response.json(names.map((name) => ({
    id: "host_" + name, name, type: "persistent", status: "connected",
    machineProviderId: null, maxPermissionMode: "full",
    lifecycle: { phase: "active", suspendedAt: null, message: null, pendingLog: "", teardown: null },
    lastSeenAt: 1, route: null, lastRejectedProtocolVersion: null, createdAt: 1, updatedAt: 1,
  })));
};
`;
const preload = "data:text/javascript," + encodeURIComponent(preloadSource);
env.NODE_OPTIONS = `--import=${preload}`;

try {
  for (const [scenario, override, expectedIds] of [
    ["explicit URL", { BB_SERVER_URL: alternateUrl }, ["host_alternate-a"]],
    ["data directory only", {}, ["host_default-a", "host_default-b"]],
  ]) {
    function cli(...args) {
      const result = spawnSync(process.execPath, ["packages/bb-app/host-package/dist/bb.js", ...args], {
        encoding: "utf8", env: { ...env, ...override }, timeout: 15_000,
      });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(result.stdout + result.stderr);
      return result;
    }
    const line = cli("--help").stdout.split("\n").find((line) => line.startsWith("  BB_SERVER_URL:"));
    const result = cli("host", "list", "--json");
    const ids = JSON.parse(result.stdout).map(({ id }) => id);
    console.log(scenario);
    console.log(line);
    console.log("  host IDs:", JSON.stringify(ids));
    console.log("  stderr:", JSON.stringify(result.stderr));
    if (line !== `  BB_SERVER_URL: ${override.BB_SERVER_URL ?? defaultUrl}` ||
        JSON.stringify(ids) !== JSON.stringify(expectedIds)) {
      throw new Error("Unexpected CLI routing");
    }
    if (override.BB_SERVER_URL === undefined && !result.stderr.includes("BB_SERVER_URL")) {
      process.exitCode = 1;
      console.log("  FAIL: fallback should tell the caller how to select the server");
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
