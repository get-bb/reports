import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import plugin from "./server.js";

it("probes only the active daemon, including after the retry delay", async () => {
  const ready = makeHostResponse({ id: "ready" });
  const hosts = [
    ready,
    ...(["removing", "suspending"] as const).map((phase) =>
      makeHostResponse({ id: phase, lifecycle: { ...ready.lifecycle, phase } }),
    ),
  ];
  const { bb, harness } = createFakePluginHost({
    pluginId: "concurrency-limit",
    sdk: { hosts: { list: async () => hosts }, subscribe: () => () => {} },
    experimental_callHostRpc: ({ hostId }) => {
      if (hostId !== ready.id) throw new Error("Inactive machine");
      return { availableParallelism: 8 };
    },
  });
  await plugin(bb);

  vi.useFakeTimers();
  const service = harness.behavior.runService("capacity-detector");
  try {
    await vi.advanceTimersByTimeAsync(1_000);
    expect(
      harness.experimental_hostRpcCalls.map(({ hostId }) => hostId),
    ).toEqual(["ready"]);
  } finally {
    service.controller.abort();
    await service.done;
    vi.useRealTimers();
  }
});

it("resamples a connected daemon when pause rollback marks it active", async () => {
  type Subscription = Extract<
    Parameters<BbPluginApi["sdk"]["subscribe"]>[0],
    { event: "host:changed" }
  >;
  let subscription: Subscription | undefined;
  const ready = makeHostResponse({ id: "rollback" });
  let host = makeHostResponse({
    id: ready.id,
    lifecycle: { ...ready.lifecycle, phase: "suspending" },
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "concurrency-limit",
    sdk: {
      hosts: { list: async () => [host] },
      subscribe(request) {
        if (request.event === "host:changed") subscription = request;
        return () => {};
      },
    },
    // Permit the startup call to settle so retries cannot mask a missed event.
    experimental_callHostRpc: () => ({ availableParallelism: 8 }),
  });
  await plugin(bb);

  vi.useFakeTimers();
  const service = harness.behavior.runService("capacity-detector");
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(1);
    const beforeRollback = harness.experimental_hostRpcCalls.length;

    host = ready;
    if (!subscription) throw new Error("Host subscription was not registered");
    subscription.callback({
      type: "changed",
      entity: "host",
      id: ready.id,
      changes: ["host-disconnected"],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(
      harness.experimental_hostRpcCalls.slice(beforeRollback),
    ).toMatchObject([{ hostId: ready.id, method: "getCapacity" }]);
  } finally {
    service.controller.abort();
    await service.done;
    vi.useRealTimers();
  }
});
