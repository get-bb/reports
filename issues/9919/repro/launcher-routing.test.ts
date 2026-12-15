import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  getClaudeProviderInstallationStatus,
  getClaudeProviderInstallationRun,
} from "./provider-maintenance.js";

it.skipIf(process.platform === "win32")(
  "retains native update eligibility through a forwarding process",
  async () => {
    const root = await mkdtemp(path.resolve(".routing-"));
    const native = path.join(root, ".local", "bin", "claude");
    const relay = path.join(root, "relay");
    const feed = vi.fn(async () => new Response("2.1.285"));
    vi.stubGlobal("fetch", feed);
    async function program(file: string, body: string) {
      await writeFile(file, "#!" + process.execPath + "\n" + body, {
        mode: 0o755,
      });
    }
    try {
      await mkdir(path.dirname(native), { recursive: true });
      await program(
        native,
        `
      if (process.argv[2] !== "--version") process.exit(1);
      console.log("2.1.274 (Claude Code)");
    `,
      );
      await program(
        relay,
        `
      import("node:child_process").then(({execFileSync}) =>
        execFileSync(${JSON.stringify(native)}, process.argv.slice(2), {stdio:"inherit"}));
    `,
      );
      await program(
        path.join(root, "npm"),
        `
      if (process.argv[2] === "view") console.log(JSON.stringify({latest:"2.1.285"}));
      else process.exit(1);
    `,
      );
      const env = { HOME: root, PATH: root, CLAUDE_CONFIG_DIR: root };
      async function inspect(executable: string) {
        const config = { ...env, BB_CLAUDE_CODE_EXECUTABLE: executable };
        feed.mockClear();
        const status = await getClaudeProviderInstallationStatus(config, true);
        expect(status).toMatchObject({
          installed: true,
          executablePath: executable,
          installSource: "external",
          currentVersion: "2.1.274",
          latestVersion: "2.1.285",
          needsUpdate: true,
        });
        const nativeChecks = feed.mock.calls.length;
        const run = await getClaudeProviderInstallationRun(config, "update");
        return {
          nativeChecks,
          action: status.installAction?.kind ?? null,
          available: run.available,
        };
      }
      const direct = await inspect(native);
      const forwarded = await inspect(relay);
      console.log(JSON.stringify({ direct, forwarded }));
      expect(direct).toEqual({
        nativeChecks: 1,
        action: "update",
        available: true,
      });
      expect(forwarded).toEqual(direct);
    } finally {
      vi.unstubAllGlobals();
      await rm(root, { recursive: true, force: true });
    }
  },
  15000,
);
