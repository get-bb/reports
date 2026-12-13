import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { vi, expect, it } from "vitest";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import { resolveThreadRuntimeCommandConfig } from "../../src/services/threads/thread-runtime-config.js";
import { buildSessionOptions } from "../../../../plugins/provider-claude-code/src/bridge/session-options.js";
import { SdkSession } from "../../../../plugins/provider-claude-code/src/bridge/sdk-session.js";

const marker = "violet-lantern-rule-73";
const count = (v: unknown) => JSON.stringify(v ?? "").split(marker).length - 1;
const model = "claude-sonnet-4-6";

it.each(["nested", "outside", "excluded"])(
  "delivers one user rule per request: %s",
  async (layout) => {
    await withTestHarness(async ({ deps, config: { dataDir } }) => {
      const home = await mkdtemp(join(tmpdir(), "rule-check-"));
      const cwd = join(
        layout !== "outside" ? dataDir : home,
        "plugins",
        "environment-git-worktree",
        "host-data",
        "worktrees",
        "sample-1",
        "demo",
      );
      const counts: Record<string, number> = {};
      let called = false;
      let seq = 0;
      const server = createServer(async (req, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        if (req.url?.split("?")[0] !== "/v1/messages") {
          res.end("{}");
          return;
        }
        const b = JSON.parse(raw);
        const msgs = JSON.stringify(b.messages);
        const main =
          !called &&
          msgs.includes("parent-ping") &&
          b.tools?.some((t: { name: string }) => t.name === "Agent");
        const child =
          msgs.includes("child-ping") && !msgs.includes("toolu_sample");
        if (main || child) {
          const who = main ? "main" : "child";
          const sys = count(b.system),
            msg = count(b.messages);
          console.log(
            layout,
            who,
            "system",
            sys,
            "messages",
            msg,
            "file",
            msgs.includes(join(dataDir, "AGENTS.md")),
          );
          counts[who] = sys + msg;
        }
        if (main) called = true;
        const input = {
          description: "Local test",
          subagent_type: "general-purpose",
          prompt: "child-ping",
        };
        const block = main
          ? { type: "tool_use", id: "toolu_sample", name: "Agent", input }
          : { type: "text", text: "ok" };
        const usage = { input_tokens: 10, output_tokens: 5 };
        const stop_reason = main ? "tool_use" : "end_turn";
        const message = {
          id: "msg_test" + ++seq,
          type: "message",
          role: "assistant",
          model: b.model,
          usage,
          stop_reason,
          stop_sequence: null,
          content: [block],
        };
        if (!b.stream) {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(message));
          return;
        }
        res.setHeader("Content-Type", "text/event-stream");
        const event = (type: string, data = {}) =>
          res.write(
            "event: " +
              type +
              "\ndata: " +
              JSON.stringify({ type, ...data }) +
              "\n\n",
          );
        event("message_start", {
          message: { ...message, content: [], stop_reason: null },
        });
        event("content_block_start", {
          index: 0,
          content_block: main
            ? { ...block, input: {} }
            : { type: "text", text: "" },
        });
        event("content_block_delta", {
          index: 0,
          delta: main
            ? { type: "input_json_delta", partial_json: JSON.stringify(input) }
            : { type: "text_delta", text: "ok" },
        });
        event("content_block_stop", { index: 0 });
        event("message_delta", {
          delta: { stop_reason, stop_sequence: null },
          usage,
        });
        event("message_stop");
        res.end();
      });
      let session: SdkSession | undefined;
      try {
        const port =
          Number(process.env.PROBE_PORT) +
          ["nested", "outside", "excluded"].indexOf(layout);
        await new Promise<void>((ok, fail) =>
          server.once("error", fail).listen(port, "127.0.0.1", ok),
        );
        const source = join(home, "source");
        await mkdir(source);
        const git = (...args: string[]) =>
          execFileSync("git", args, { cwd: source, stdio: "pipe" });
        git("init", "-q");
        git(
          "-c",
          "user.name=Test",
          "-c",
          "user.email=fixture@example.org",
          "commit",
          "--allow-empty",
          "-qm",
          "init",
        );
        git("worktree", "add", "--detach", cwd, "HEAD");
        await writeFile(join(dataDir, "AGENTS.md"), marker + "\n");
        const hostId = "host-fixture";
        seedHostSession(deps, { id: hostId });
        const { project } = seedProjectWithSource(deps, {
          hostId,
          path: source,
        });
        const environment = seedEnvironment(deps, {
          hostId,
          projectId: project.id,
          path: cwd,
        });
        const thread = seedThread(deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId: "claude-code",
        });
        const runtime = await resolveThreadRuntimeCommandConfig(deps, {
          thread,
          model,
          environment,
        });
        const options = buildSessionOptions(
          {
            baseInstructions: runtime.instructions,
            instructionMode: runtime.instructionMode,
            cwd,
            model,
            permissionMode: "default",
            permissionScope: "workspace",
            serviceTier: "default",
            workflowsEnabled: false,
            chromeEnabled: false,
            artifactsEnabled: false,
            disable1MContext: false,
            sandboxEnabled: false,
          },
          {
            HOME: home,
            PATH: "/usr/bin:/bin",
            CLAUDE_CONFIG_DIR: join(home, ".claude"),
            BB_CLAUDE_CODE_EXECUTABLE: resolve(
              realpathSync(
                "../../plugins/provider-claude-code/node_modules/@anthropic-ai/claude-agent-sdk",
              ),
              "../claude-agent-sdk-linux-x64/claude",
            ),
            ANTHROPIC_BASE_URL: "http://127.0.0.1:" + port,
            ANTHROPIC_API_KEY: "local-test-only",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            DISABLE_AUTOUPDATER: "1",
          },
        );
        if (layout === "excluded")
          options.settings = {
            ...options.settings,
            claudeMdExcludes: [join(dataDir, "AGENTS.md")],
          };
        options.allowedTools = ["Agent"];
        const done = Promise.withResolvers<void>();
        session = new SdkSession(
          options,
          (m) => {
            if (m.type === "result")
              m.is_error
                ? done.reject(Error("SDK result error"))
                : done.resolve();
          },
          (e) => done.reject(e ?? Error("SDK closed")),
        );
        session.start();
        await session.pushInput("parent-ping");
        await done.promise;
        await vi.waitFor(() => expect(counts).toHaveProperty("child"), {
          timeout: 5000,
        });
        expect(counts).toEqual({ main: 1, child: 1 });
      } finally {
        session?.stop();
        server.close();
        server.closeAllConnections();
        await rm(home, { force: true, recursive: true, maxRetries: 3 });
      }
    });
  },
  45000,
);
