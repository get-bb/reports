import { readFileSync } from "node:fs";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import acpProvidersPlugin from "./server.js";

const providerId = "acp-antigravity";
const manifest = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { bb: { branding: { experimental_icons: Record<string, string> } } };

it.each([
  ["host_supports", "host_omits"],
  ["host_omits", "host_supports"],
])("isolates tip-fork probes when %s runs before %s", async (first, second) => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-acp",
    experimental_declaredIconNames: Object.keys(
      manifest.bb.branding.experimental_icons,
    ),
    experimental_callHostRpc: ({ hostId }) => ({
      reachable: true,
      fork: hostId === "host_supports",
    }),
  });
  harness.sdk.stub("environments.get", async ({ environmentId }) => ({
    hostId: environmentId === "env_supports" ? "host_supports" : "host_omits",
  }));
  await acpProvidersPlugin(bb);

  const declaredFork = () =>
    harness.registrations.providerRegistrations.find(
      ({ id }) => id === providerId,
    )?.capabilities.fork;
  expect(declaredFork()).toBe("tip");

  for (const hostId of [first, second]) {
    const { errors } = await harness.emitThreadEvent("thread.active", {
      thread: makeThreadResponse({
        id: hostId === "host_supports" ? "thr_supports" : "thr_omits",
        providerId,
        environmentId:
          hostId === "host_supports" ? "env_supports" : "env_omits",
        status: "active",
      }),
    });
    expect(errors).toEqual([]);
  }

  expect.soft(harness.experimental_hostRpcCalls.map(({ hostId }) => hostId))
    .toEqual([first, second]);
  // Both threads share this declaration; setting it to none disables A too.
  expect(declaredFork()).toBe("tip");
});
