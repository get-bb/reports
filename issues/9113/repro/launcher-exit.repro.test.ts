import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  experimental_assembleCapturedThreadEvents as assemble,
  experimental_createBridgeJsonRpcTestHarness as createHarness,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import { expect, it, vi } from "vitest";
import { handleLine } from "../bridge.js";

it.skipIf(process.platform === "win32")(
  "does not publish a session or accept a turn when the launcher never initializes",
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), "bb-launcher-exit-"));
    const launcher = join(cwd, "launcher.cjs");
    writeFileSync(
      launcher,
      [
        "#!/usr/bin/env node",
        'const { createInterface } = require("node:readline");',
        'const { writeFileSync } = require("node:fs");',
        'const { join } = require("node:path");',
        "function refuse(reason) {",
        '  writeFileSync(join(__dirname, "refused"), reason);',
        '  process.stderr.write("fixture declined startup\\n", () => process.exit(23));',
        "}",
        'const timeout = setTimeout(() => refuse("no user input"), 2000);',
        'createInterface({ input: process.stdin }).on("line", (line) => {',
        '  if (JSON.parse(line).type !== "user") return;',
        "  clearTimeout(timeout);",
        '  refuse("user input arrived before initialization");',
        "});",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    vi.stubEnv("BB_CLAUDE_CODE_EXECUTABLE", launcher);
    vi.stubEnv("CLAUDE_CONFIG_DIR", cwd);
    const bridge = createHarness(handleLine);
    const threadId = "thread-launcher-fixture";
    const options = {
      permissionMode: "accept-edits",
      permissionScope: "workspace",
      approvalReviewer: "user",
      permissionEscalation: "ask",
      instructions: "Test launch handling",
      providerOptions: { workflowsEnabled: false },
    };
    try {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd,
        instructionMode: "append",
        options,
      });
      const start = await bridge.waitForResponse(1);
      if (
        start.result &&
        typeof start.result === "object" &&
        !Array.isArray(start.result) &&
        typeof start.result.providerThreadId === "string"
      ) {
        bridge.sendRequest(2, "turn/start", {
          threadId,
          providerThreadId: start.result.providerThreadId,
          clientRequestId: "creq_abcdefghjk",
          input: [{ type: "text", text: "Summarize a blank page" }],
          options,
        });
        await bridge.waitForResponse(2);
      }

      const launcherFailure = "fixture declined startup";
      await vi.waitFor(
        () =>
          expect(JSON.stringify(bridge.messages)).toContain(launcherFailure),
        { timeout: 5_000 },
      );
      expect({
        launcher: readFileSync(join(cwd, "refused"), "utf8"),
        startReturnedLauncherError:
          start.error?.message.includes(launcherFailure) ?? false,
        identityEvents: bridge.messages.filter(
          (m) => m.method === "thread/identity",
        ).length,
        acceptedInputs: assemble(bridge.messages, "claude-code").filter(
          (e) => e.type === "turn/input/accepted",
        ).length,
      }).toEqual({
        launcher: "no user input",
        startReturnedLauncherError: true,
        identityEvents: 0,
        acceptedInputs: 0,
      });
    } finally {
      bridge.restore();
      vi.unstubAllEnvs();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
  10_000,
);
