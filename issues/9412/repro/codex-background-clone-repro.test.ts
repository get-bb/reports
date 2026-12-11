import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadTimelineResponseSchema } from "@bb/server-contract";
import { experimental_createDeltaAssembler as createDeltaAssembler } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { expect, it } from "vitest";
import { createCodexEventTranslator } from "../../../../plugins/provider-codex/src/translator.js";
import { readJson } from "../helpers/json.js";
import { seedEvent, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it.each([
  ["with no item completion", false],
  ["with matching item completion (control)", true],
] as const)(
  "lists no finished clone %s",
  async (_label, completionDelivered) => {
    const dir = mkdtempSync(join(tmpdir(), "bb-clone-repro-"));
    try {
      execFileSync("git", ["init", "--bare", "--quiet", "source.git"], {
        cwd: dir,
      });
      await withTestHarness(async (harness) => {
        const { thread, environment } = seedThreadFixture(harness);
        const providerThreadId = "provider-thread";
        const translator = createCodexEventTranslator({
          additionalWorkspaceWriteRoots: [],
        });
        const assembler = createDeltaAssembler({
          providerId: "codex",
          entropyPrefix: "clone-repro",
          textDeltaFlushMs: 0,
        });
        let sequence = 0;
        const send = (method: string, params: Record<string, unknown>) => {
          const events = assembler.assemble({
            threadId: thread.id,
            deltas: translator.translateEvent({
              jsonrpc: "2.0",
              method,
              params: { threadId: providerThreadId, ...params },
            }),
          });
          for (const {
            type,
            scope,
            threadId: _unstampedThreadId,
            ...data
          } of events) {
            seedEvent(harness.deps, {
              threadId: thread.id,
              environmentId: environment.id,
              providerThreadId,
              sequence: ++sequence,
              type,
              scope,
              data: { ...data, providerThreadId },
            });
          }
        };
        const list = async () => {
          const response = await harness.app.request(
            "/api/v1/threads/" + thread.id + "/background-tasks",
          );
          expect(response.status).toBe(200);
          return readJson(response);
        };
        const banner = async () => {
          const response = await harness.app.request(
            "/api/v1/threads/" + thread.id + "/timeline",
          );
          expect(response.status).toBe(200);
          return threadTimelineResponseSchema
            .parse(await readJson(response))
            .activeBackgroundCommands.map(
              ({ taskType, taskStatus, stoppable }) => ({
                taskType,
                taskStatus,
                stoppable,
              }),
            );
        };
        const command = "git clone --quiet --no-hardlinks source.git checkout";
        const item = {
          type: "commandExecution",
          id: "clone-item",
          command,
          cwd: dir,
          processId: "clone-terminal",
          source: "unifiedExecStartup",
          status: "inProgress",
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
        };
        const turn = (id: string, status: string) => ({
          id,
          status,
          items: [],
          error: null,
        });

        send("turn/started", { turn: turn("turn-1", "inProgress") });
        send("item/started", { turnId: "turn-1", item });
        send("turn/completed", { turn: turn("turn-1", "completed") });
        expect(await list()).toMatchObject({
          backgroundTasks: [
            { taskType: "local_bash", taskStatus: "running", stoppable: true },
          ],
        });

        expect(await banner()).toEqual([
          { taskType: "local_bash", taskStatus: "running", stoppable: true },
        ]);

        // Synchronous completion proves the fixture child has exited. The provider
        // event stream is controlled, not captured from live Codex.
        execFileSync(
          "git",
          ["clone", "--quiet", "--no-hardlinks", "source.git", "checkout"],
          {
            cwd: dir,
            stdio: "pipe",
          },
        );
        expect(existsSync(join(dir, "checkout", ".git", "HEAD"))).toBe(true);
        send("turn/started", { turn: turn("turn-2", "inProgress") });
        if (completionDelivered) {
          send("item/completed", {
            turnId: "turn-1",
            item: { ...item, status: "completed", exitCode: 0, durationMs: 1 },
          });
        }
        send("turn/completed", { turn: turn("turn-2", "completed") });

        expect({ list: await list(), banner: await banner() }).toEqual({
          list: { backgroundTasks: [] },
          banner: [],
        });
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
