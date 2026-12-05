import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { handleLine } from "./bridge.js";

const root = mkdtempSync(join(tmpdir(), "bb-acp-shim-"));
const bin = join(root, "npm bin");
const cwd = join(root, "workspace");
const agent = fileURLToPath(new URL("./fake-acp-agent.mjs", import.meta.url));
const command = "bb-probe-acp-shim";
const windows = process.platform === "win32";
mkdirSync(bin);
mkdirSync(cwd);
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
try {
  writeFileSync(
    join(bin, command),
    windows
      ? "#!/bin/sh\nexit 91\n"
      : "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 2.0.0; exit; fi\n"
        + "exec " + quote(process.execPath) + " " + quote(agent) + " \"$@\"\n",
    { mode: 0o755 },
  );
  if (windows) {
    writeFileSync(join(bin, command + ".cmd"), [
      "@echo off",
      'if "%~1"=="--version" (',
      "  echo 2.0.0",
      "  exit /b 0",
      ")",
      '"' + process.execPath + '" "' + agent + '" %*',
      "",
    ].join("\r\n"));
  }
  const path = [bin, process.env.PATH ?? process.env.Path ?? ""].join(delimiter);
  const envVars = { PATH: path, FAKE_ACP_MODELS_FIELD: "1" };
  const providerOptions = {
    acpLaunchSpec: { displayName: "Fixture", command, args: [], env: {} },
  };
  async function request(method, params) {
    const write = process.stdout.write;
    let response;
    process.stdout.write = (chunk) => {
      for (const line of String(chunk).trim().split("\n").filter(Boolean)) {
        const message = JSON.parse(line);
        if (message.id === method) response = message;
      }
      return true;
    };
    try {
      handleLine(JSON.stringify({
        jsonrpc: "2.0", id: method, method, params: { ...params, envVars, providerOptions },
      }));
      for (let i = 0; !response && i < 700; i++) await setTimeout(50);
    } finally {
      process.stdout.write = write;
    }
    assert.ok(response, "missing response for " + method);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result;
  }

  const status = await request("provider/installation/status", { providerId: "acp-shim-fixture" });
  console.log("installation:", status.installed, status.currentVersion);
  assert.equal(status.installed, true);
  assert.equal(status.currentVersion, "2.0.0");
  const result = await request("model/list", { cwd });
  const models = result.models.map((model) => model.id);
  console.log("catalog:", models.join(", "));
  assert.deepEqual(models, ["fake/default", "fake/strong"]);
} finally {
  rmSync(root, { recursive: true, force: true });
}
