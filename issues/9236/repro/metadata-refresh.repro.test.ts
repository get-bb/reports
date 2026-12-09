import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerUsageSource } from "../provider-acp/src/usage-source.js";
import registerDisplay, { providerUsageRpcContract } from "./server.js";
import { usageListMethod } from "./usage-source-contract.js";

const agy = {
  id: "acp-antigravity",
  pluginId: "provider-acp",
  displayName: "Antigravity",
  logoUrl: "/api/v1/system/providers/acp-antigravity/logo",
  icon: { glyph: "provider-acp/registry-antigravity-acp" },
  strings: { signInHint: "Use the Antigravity CLI to sign in." },
};
const other = {
  id: "fixture-acp",
  pluginId: "provider-acp",
  displayName: "Fixture",
  logoUrl: null,
};

it.each([
  {
    scope: "installing host (control)",
    primaryHostId: "local",
    machineIds: ["work"],
  },
  { scope: "all hosts, no primary", primaryHostId: null, machineIds: null },
  {
    scope: "all hosts, other primary",
    primaryHostId: "local",
    machineIds: null,
  },
  { scope: "primary host", primaryHostId: "local", machineIds: ["local"] },
  {
    scope: "shared source",
    primaryHostId: "local",
    machineIds: ["source:shared"],
  },
])(
  "keeps registered metadata when refreshing $scope",
  async ({ primaryHostId, machineIds }) => {
    const listHosts = async () => [
      makeHostResponse({ id: "local", status: "connected" }),
      makeHostResponse({ id: "work", status: "connected" }),
    ];
    const source = createFakePluginHost({
      pluginId: "provider-acp",
      sdk: {
        hosts: { list: listHosts },
        providers: {
          list: async ({ hostId } = {}) =>
            hostId === "work" ? [agy, other] : [other],
        },
      },
    });
    const display = createFakePluginHost({
      pluginId: "provider-usage",
      sdk: {
        hosts: { list: listHosts },
        system: { config: async () => ({ primaryHostId }) },
        providers: {
          list: async (input) =>
            (input?.hostId ?? primaryHostId) === "work"
              ? [agy, other]
              : [other],
          catalog: async () =>
            [agy, other].map((info) => ({
              id: info.id,
              displayName: info.displayName,
              logoUrl: info.logoUrl,
              pluginId: info.pluginId,
              pluginName: "ACP",
              pluginEnabled: true,
              enabled: true,
              available: true,
              info,
            })),
        },
        plugins: {
          experimental_discoverRpc: async () => [
            {
              pluginId: "provider-acp",
              displayName: "ACP",
              method: usageListMethod,
            },
          ],
          callRpc: ({ method, input }) =>
            source.harness.behavior.callRpc(method, input),
        },
      },
    });
    registerUsageSource(source.bb);
    registerDisplay(display.bb);
    try {
      const snapshot = await display.harness.behavior.callRpc("getUsage", {
        force: false,
        machineIds,
        providerIds: [],
        maxAgeMs: 0,
      });
      const output = providerUsageRpcContract.getUsage.output.parse(snapshot);
      const work = output.machines.find((machine) => machine.id === "work");
      const antigravity = work?.providers.find(
        (provider) => provider.providerId === agy.id,
      );
      expect.soft(antigravity).toMatchObject({
        displayName: agy.displayName,
        logoUrl: agy.logoUrl,
        icon: agy.icon,
        signInHint: agy.strings.signInHint,
      });
      expect(work?.providers.map((provider) => provider.providerId)).toEqual([
        agy.id,
        other.id,
      ]);
    } finally {
      await display.harness.lifecycle.dispose();
      await source.harness.lifecycle.dispose();
    }
  },
);
