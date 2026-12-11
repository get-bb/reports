import { getStoredProviderSession, getThread } from "@bb/db";
import { THREAD_CONTEXT_CLEAR_OPERATION } from "@bb/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearThreadContext } from "../../src/services/threads/thread-context-clear.js";
import { installBbHarness, setSeam } from "../helpers/bb-harness.js";
import {
  createServerPlacedThread,
  send,
  storedRows,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import { createTestAppHarness, type TestAppHarness } from "../helpers/test-app.js";

const before = "synthetic context marker before reset";
const after = "synthetic context marker after reset";

describe("environmentless context reset", () => {
  let harness: TestAppHarness;
  let priorInputInNextTurn: boolean[];

  beforeEach(async () => {
    priorInputInNextTurn = [];
    setSeam({
      echo: {
        answer({ messages }) {
          const inputs = messages.filter((message) => message.role === "user");
          if (JSON.stringify(inputs.at(-1))?.includes(after)) {
            priorInputInNextTurn.push(
              inputs.slice(0, -1).some((input) => JSON.stringify(input).includes(before)),
            );
          }
          return undefined;
        },
      },
    });
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    await installBbHarness(harness, "direct");
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    await harness.cleanup();
  });

  async function completedFirstTurn() {
    const thread = await createServerPlacedThread(harness, "bb-harness", before);
    expect(thread.environmentId).toBeNull();
    await waitForTimeline(harness, thread.id, "echo: " + before, 20_000);
    await waitForStatus(harness, thread.id, "idle", 20_000);
    expect(getStoredProviderSession(harness.db, thread.id).kind).toBe("owned");
    return thread;
  }

  function hasClearEvent(threadId: string) {
    return storedRows(harness, threadId).some(
      (row) =>
        row.type === "system/operation" &&
        row.data.operation === THREAD_CONTEXT_CLEAR_OPERATION &&
        row.data.status === "completed",
    );
  }

  it.each(["clear action", "built-in command"] as const)(
    "clears through the %s",
    async (entry) => {
      const thread = await completedFirstTurn();
      const viaMessage = entry === "built-in command";
      const path = viaMessage ? "send" : "context/clear";
      const response = await harness.app.request(
        "/api/v1/threads/" + thread.id + "/" + path,
        {
          method: "POST",
          ...(viaMessage && {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              mode: "auto",
              input: [{
                type: "text",
                text: "/clear",
                mentions: [{
                  start: 0,
                  end: 6,
                  resource: {
                    kind: "command",
                    trigger: "/",
                    name: "clear",
                    source: "command",
                    origin: "builtin",
                    label: "clear",
                    argumentHint: null,
                  },
                }],
              }],
            }),
          }),
        },
      );
      const body = await response.text();
      expect(response.ok, entry + ": HTTP " + response.status + " " + body).toBe(true);
      expect(hasClearEvent(thread.id)).toBe(true);
    },
    60_000,
  );

  it("does not present earlier input to the model after an internal clear", async () => {
    const created = await completedFirstTurn();
    const thread = getThread(harness.db, created.id);
    if (thread === null) throw new Error("Test thread disappeared");

    // Isolate the behavior after the two HTTP entry points' environment check.
    await clearThreadContext(harness.deps, {
      thread,
      // @ts-expect-error The service type requires an environment, but the downstream stop supports null.
      environment: null,
    });
    expect(hasClearEvent(thread.id)).toBe(true);
    expect(getStoredProviderSession(harness.db, thread.id)).toEqual({ kind: "none" });

    await send(harness, thread.id, after);
    await waitForTimeline(harness, thread.id, "echo: " + after, 20_000);
    await waitForStatus(harness, thread.id, "idle", 20_000);
    expect(priorInputInNextTurn, "earlier synthetic input seen by the next model call").toEqual([false]);
  }, 60_000);
});
