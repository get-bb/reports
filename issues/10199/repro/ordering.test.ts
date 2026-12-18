import { expect, it } from "vitest";
import { experimental_createDeltaAssembler } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { RuntimeTurnState } from "../../../packages/agent-runtime/src/runtime-turn-state.js";
import { transitionThreadLifecycle } from "../../../apps/server/src/services/threads/lifecycle/machine.js";
import { createCodexEventTranslator } from "./translator.js";

it.each([false, true])("preserves the active parent (child first: %s)", (early) => {
  const translator = createCodexEventTranslator({ additionalWorkspaceWriteRoots: [] });
  const assembler = experimental_createDeltaAssembler({
    providerId: "codex", entropyPrefix: "probe", textDeltaFlushMs: 0,
  });
  const active = new RuntimeTurnState();
  const threadId = "bb-test";
  const root = "provider-main";
  const worker = "provider-worker";
  const turn = (threadId: string, id: string, done = false) => ({
    method: done ? "turn/completed" : "turn/started",
    params: { threadId, turn: { id, status: done ? "completed" : "inProgress" } },
  });
  const spawn = {
    method: "item/completed",
    params: { threadId: root, turnId: "main-run", item: {
      type: "subAgentActivity", kind: "started", id: "job",
      agentPath: "/root/review", agentThreadId: worker,
    } },
  };
  const child = turn(worker, "review-run");
  const roots = new Set<string>();
  let closes = 0;
  let status = "active";
  const history = [];
  for (const notification of [
    turn(root, "main-run"), ...(early ? [child, spawn] : [spawn, child]),
    turn(worker, "review-run", true),
  ]) {
    const deltas = translator.translateEvent({ jsonrpc: "2.0", ...notification });
    for (const event of assembler.assemble({ threadId, deltas })) {
      active.observe({ ...event, threadId });
      if (event.scope.kind !== "turn") continue;
      const turnId = event.scope.turnId;
      if (event.type === "turn/started" && !event.parentToolCallId) roots.add(turnId);
      if (event.type === "item/completed" && event.item.type === "delegation"
          && event.item.status === "completed") closes++;
      // Model the server's stored root-start gate; no server or DB in this probe.
      if (event.type === "turn/completed" && roots.has(turnId)) {
        status = transitionThreadLifecycle({
          status: "active", activeTurnId: turnId, archived: false, deleted: false,
          provisioning: false, stop: null, requests: [], heldCompletion: null,
        }, { type: "turn.completed", turnId, status: event.status }).next.status;
      }
    }
    const id = active.getActiveTurnId(threadId);
    history.push(id === null ? "none" :
      id === assembler.getBbTurnId(threadId, "main-run") ? "main" : "worker");
  }
  expect({ roots: roots.size, history, closes, status }).toEqual({
    roots: 1, history: ["main", "main", "main", "main"], closes: 1, status: "active",
  });
});
