import { getThread, listQueuedThreadMessages } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import { buildTurnFailedEvent } from "../../src/services/threads/turn-failed.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import {
  reportQueuedCommandError,
  waitForQueuedCommand,
  waitForQueuedCommandAfter,
} from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const input = textInput("Reply with ok");
const timeout = `codex app-server did not answer ${"thread/start"} within ${60_000}ms`;

async function timeOutFirstStart(harness: TestAppHarness) {
  const { host } = seedHostSession(harness.deps, { id: "codex-timeout-host" });
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    status: "ready",
  });
  const thread = await createThreadFromRequest(harness.deps, {
    projectId: project.id,
    environment: { type: "reuse", environmentId: environment.id },
    providerId: "codex",
    model: "gpt-5",
    input,
    origin: "app",
    startedOnBehalfOf: null,
  });
  const command = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.start" && command.threadId === thread.id,
  );
  if (command.command.type !== "thread.start")
    throw new Error("Missing start command");
  const requestId = command.command.requestId;
  // Inject the daemon's failed answer, not a timeout waiting for the daemon.
  await reportQueuedCommandError(harness, command, {
    errorCode: "command_failed",
    errorMessage: timeout,
  });

  const failedThread = getThread(harness.db, thread.id);
  if (failedThread == null) throw new Error("Missing BB thread");
  expect(failedThread.status).toBe("error");
  const rows = listEvents(harness.db, { threadId: thread.id });
  expect(rows.some(({ type }) => type === "provider/error")).toBe(false);
  expect(rows.some(({ type }) => type === "client/turn/rejected")).toBe(false);
  const error = rows.find(({ type }) => type === "system/error");
  expect(JSON.parse(error?.data ?? "null")).toMatchObject({
    code: "thread_command_failed",
    message: ["Command", "thread.start", "failed"].join(" "),
    detail: timeout,
  });
  const failure = buildTurnFailedEvent(harness.db, thread.id);
  expect(failure).toMatchObject({
    requestId,
    inputAccepted: false,
    turnId: null,
    attemptNumber: 1,
  });
  if (failure == null) throw new Error("Missing failed-turn event");
  return { command, failedThread, failure, requestId };
}

describe("Codex startup retry reproduction", () => {
  it("automatically queues a replay after an unanswered initial construction", async () => {
    await withTestHarness(async (harness) => {
      const { failedThread, failure, requestId } =
        await timeOutFirstStart(harness);
      const module = await import(
        new URL("../../../../plugins/provider-retry/server.ts", import.meta.url)
          .href
      );
      const activate: (bb: BbPluginApi) => Promise<void> = module.default;
      const plugin = createFakePluginHost({
        pluginId: "provider-retry",
        sdk: {
          threads: {
            retry: async (args) =>
              retryFailedTurn(harness.deps, {
                thread: failedThread,
                request: {
                  turnRequestId: args.turnRequestId ?? null,
                  sendAt: args.sendAt ?? null,
                  reason: args.reason ?? "Startup recovery",
                },
              }),
          },
        },
      });
      try {
        await activate(plugin.bb);
        expect(
          (
            await plugin.harness.behavior.emitThreadEvent(
              "turn.failed",
              failure,
            )
          ).errors,
        ).toEqual([]);
        const diagnostic = await plugin.harness.behavior.callRpc(
          "decision.get",
          {
            threadId: failedThread.id,
          },
        );
        const queue = listQueuedThreadMessages(harness.db, failedThread.id)
          .map(toThreadQueuedMessage)
          .map(({ payload }) => payload);
        expect(diagnostic).toMatchObject({ requestId });
        const { decision } = z
          .object({
            decision: z.object({ kind: z.string(), reason: z.string() }),
          })
          .parse(diagnostic);
        expect
          .soft(
            decision.kind,
            `Provider Retry returned ${decision.kind}: ${decision.reason}; turn.failed.errorInfo=${JSON.stringify(failure.errorInfo)}`,
          )
          .toBe("retry");
        expect
          .soft(queue)
          .toMatchObject([
            { kind: "retry", retryOfTurnRequestId: requestId, attempt: 2 },
          ]);
      } finally {
        await plugin.harness.dispose();
      }
    });
  });

  it("can replay the same first input manually in the same BB thread", async () => {
    await withTestHarness(async (harness) => {
      const { command, failedThread, requestId } =
        await timeOutFirstStart(harness);
      const result = await retryFailedTurn(harness.deps, {
        thread: failedThread,
        request: {
          turnRequestId: requestId,
          sendAt: null,
          reason: "Manual retry",
        },
      });
      expect(result).toMatchObject({ delivery: "sent", attempt: 2 });
      const replay = await waitForQueuedCommandAfter(
        harness,
        command.row.cursor,
        ({ command }) =>
          command.type === "thread.start" &&
          command.threadId === failedThread.id,
      );
      expect(replay.command).toMatchObject({
        type: "thread.start",
        input: [{ type: "text", text: "Reply with ok" }],
      });
      await reportQueuedCommandError(harness, replay, {
        errorCode: "command_failed",
        errorMessage: timeout,
      });
    });
  });
});
