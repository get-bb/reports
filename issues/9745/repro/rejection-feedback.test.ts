import { getThread, listQueuedThreadMessages } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { expect, it } from "vitest";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import {
  reportQueuedCommandError,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it.each(["steer-if-supported", "queue-if-active"] as const)(
  "exposes a rejected dispatch to the sending thread (%s)",
  async (mode) => {
    await withTestHarness(async (h) => {
      const { host } = seedHostSession(h.deps, { id: "feedback-host" });
      const { project } = seedProjectWithSource(h.deps, {
        hostId: host.id,
        path: h.config.dataDir,
      });
      const env = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId: project.id,
        path: h.config.dataDir,
        status: "ready",
      });
      const common = { environmentId: env.id, projectId: project.id };
      const sender = seedThread(h.deps, { ...common, status: "active" });
      const target = seedThread(h.deps, { ...common, status: "idle" });
      seedThreadRuntimeState(h.deps, {
        environmentId: env.id,
        providerThreadId: "feedback-provider",
        threadId: target.id,
      });
      const events = (threadId: string) => listEvents(h.db, { threadId });
      const queue = (id: string) => listQueuedThreadMessages(h.db, id);
      const before = events(sender.id).length;
      const result = await acceptThreadSendRequest(h.deps, {
        senderUserId: null,
        thread: target,
        payload: {
          input: textInput("Review the build"),
          senderThreadId: sender.id,
          mode,
        },
      });
      console.log("before host reply", JSON.stringify(result));
      expect(result.delivery).toBe("sent");
      if (result.delivery !== "sent") throw new Error("Not dispatched");
      const pending = await waitForQueuedCommand(
        h,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === target.id,
      );
      if (pending.command.type !== "turn.submit")
        throw new Error("Wrong command");
      const requestId = pending.command.requestId;
      if (!requestId) throw new Error("Missing request id");
      const request = events(target.id).find(
        (e) => e.sequence === result.messageSequence,
      );
      expect(request?.type).toBe("client/turn/requested");
      expect(JSON.parse(request?.data ?? "{}")).toMatchObject({
        requestId,
        senderThreadId: sender.id,
        initiator: "agent",
      });
      await reportQueuedCommandError(h, pending, {
        errorCode: "command_failed",
        errorMessage: "Synthetic refusal",
      });
      const tail = events(target.id).filter(
        (e) => e.sequence >= (result.messageSequence ?? 0),
      );
      const rejection = tail.find((e) => e.type === "client/turn/rejected");
      expect(JSON.parse(rejection?.data ?? "{}")).toMatchObject({
        requestId,
        reason: "command_failed",
      });
      expect(tail.some((e) => e.type === "turn/input/accepted")).toBe(false);
      expect(getThread(h.db, target.id)?.status).toBe("error");
      expect(queue(target.id)).toHaveLength(0);
      const feedback = () => [
        ...events(sender.id).slice(before),
        ...queue(sender.id),
      ];
      console.log(
        "after host reply",
        tail.map((e) => e.type).join(", "),
        "sender rows:",
        feedback().length,
      );
      await expect
        .poll(
          () =>
            feedback().some((row) => {
              const text = JSON.stringify(row);
              return text.includes(target.id) && text.includes(requestId);
            }),
          { timeout: 1000 },
        )
        .toBe(true);
    });
  },
);
