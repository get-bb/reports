import { getOwnerUserId, getThread, listQueuedThreadMessages } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { turnRequestEventDataSchema, turnScope } from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import { expect, it } from "vitest";
import { queueParentSystemMessage } from "../../src/services/threads/parent-system-messages.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import {
  internalAuthHeaders,
  reportQueuedCommandSuccess,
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

it.each(["child notice", "automation", "peer thread", "person"] as const)(
  "routes %s without changing who owns the running turn",
  async (source) => {
    await withTestHarness(async (harness) => {
      const { db, deps } = harness;
      const { host, session } = seedHostSession(deps);
      const path = deps.config.dataDir;
      const { project } = seedProjectWithSource(deps, {
        hostId: host.id,
        path,
      });
      const environment = seedEnvironment(deps, {
        hostId: host.id,
        projectId: project.id,
        path,
        status: "ready",
      });
      const parent = seedThread(deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      });
      const peer = seedThread(deps, {
        parentThreadId: parent.id,
        projectId: project.id,
      });
      const providerThreadId = "fixture-provider-thread";
      seedThreadRuntimeState(deps, {
        environmentId: environment.id,
        providerThreadId,
        threadId: parent.id,
      });
      const execution = {
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      } as const;
      const senderUserId = getOwnerUserId(db);
      const requests = () =>
        listEvents(db, { threadId: parent.id })
          .filter((event) => event.type === "client/turn/requested")
          .map((event) =>
            turnRequestEventDataSchema.parse(JSON.parse(event.data)),
          );

      await expect(
        acceptThreadSendRequest(deps, {
          thread: parent,
          senderUserId,
          payload: {
            ...execution,
            input: textInput("Review the sample output."),
            mode: "start",
          },
        }),
      ).resolves.toMatchObject({ delivery: "sent" });

      const submit = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === parent.id,
      );
      if (submit.command.type !== "turn.submit") {
        throw new Error("A turn.submit command is required");
      }
      const requestId = submit.command.requestId;
      expect(
        requests().find((event) => event.requestId === requestId),
      ).toMatchObject({
        initiator: "user",
        target: { kind: "new-turn" },
      });
      const scope = turnScope("human-turn");
      const envelope = { threadId: parent.id, providerThreadId, scope };
      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId: session.id,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: parent.id,
              event: { ...envelope, type: "turn/started" },
            },
            {
              threadId: parent.id,
              event: {
                ...envelope,
                type: "turn/input/accepted",
                clientRequestId: submit.command.requestId,
              },
            },
          ]),
        }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      await reportQueuedCommandSuccess(harness, submit, {
        trace: { spans: [] },
      });
      const active = getThread(db, parent.id);
      if (active?.status !== "active") {
        throw new Error("The person's turn must still be active");
      }

      const before = requests().length;
      const input = textInput("Check the follow-up result.");
      if (source === "child notice") {
        await expect(
          queueParentSystemMessage(deps, {
            parentThreadId: parent.id,
            input,
            systemMessageKind: "child-completed",
            systemMessageSubject: {
              kind: "thread",
              threadId: peer.id,
              threadName: "Peer",
            },
          }),
        ).resolves.toBe(true);
      } else {
        await acceptThreadSendRequest(deps, {
          thread: active,
          senderUserId,
          payload: {
            ...execution,
            input,
            mode: "steer-if-active",
            ...(source === "automation"
              ? { originPluginId: "automations" }
              : {}),
            ...(source === "peer thread" ? { senderThreadId: peer.id } : {}),
          },
        });
      }

      const pending = listQueuedThreadMessages(db, parent.id);
      const subsequent = requests()
        .slice(before)
        .map((event) => ({
          initiator: event.initiator,
          target: event.target,
        }));
      expect({ pending: pending.length, subsequent }).toEqual(
        source === "person"
          ? {
              pending: 0,
              subsequent: [
                {
                  initiator: "user",
                  target: { kind: "steer", expectedTurnId: "human-turn" },
                },
              ],
            }
          : { pending: 1, subsequent: [] },
      );
    });
  },
);
