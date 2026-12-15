import { definePlugin, testFactory } from "@get-bb/plugin-sdk/next";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { expect, it, vi } from "vitest";
import { keepAwakeHostContract } from "./contract.js";
import { keepAwakeHost } from "./host.js";
import entry from "./server.js";

it("warns only once for a Linux machine while its peer catches up", async () => {
  const spawn = vi.fn();
  const linux = experimental_createHostEntryHarness(
    definePlugin({
      runtime: "host",
      contract: keepAwakeHostContract,
      apply: (ctx) => keepAwakeHost(ctx, { pid: 42, platform: "linux", spawn }),
    }),
  );
  let attempts = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "keep-awake",
    sdk: {
      subscribe: () => () => {},
      hosts: {
        list: async () =>
          ["oak", "elm"].map((id) =>
            makeHostResponse({ id, name: id, status: "connected" }),
          ),
      },
    },
    experimental_callHostRpc({ hostId }) {
      if (hostId === "elm") return { supported: true, enabled: ++attempts > 1 };
      return linux.experimental_call("setEnabled", { enabled: true });
    },
  });
  await testFactory(entry)(bb);
  await harness.runCli(["enable"]);
  vi.useFakeTimers();
  const service = harness.runService("desired-state-reconciler");
  try {
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersToNextTimerAsync();
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(2);
    expect(
      harness.experimental_hostRpcCalls.map((call) => call.hostId),
    ).toEqual(["oak", "elm", "oak", "elm"]);
    expect(spawn).not.toHaveBeenCalled();
    const messages = harness.logEntries
      .filter((log) => log.level === "warn")
      .map((log) => log.message);
    console.log(messages);
    expect(messages.filter((line) => line.includes("host oak"))).toHaveLength(
      1,
    );
  } finally {
    service.controller.abort();
    await service.done;
    vi.useRealTimers();
    await harness.dispose();
    await linux.experimental_dispose();
  }
});
