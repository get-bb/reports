// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, expect, it } from "vitest";
import { signInStartSchema } from "./src/oauth/sign-in.js";
import activate, { EXPERIMENT_KEY } from "./src/server.js";
import {
  createFakeAuthServer,
  protectServer,
} from "./src/testing/fake-auth-server.js";
import { createFakeServer } from "./src/testing/fake-server.js";
import { listen } from "./src/testing/listen.js";

declare const jsdom: { reconfigure(options: { url: string }): void };
const browserOrigin = "http://192.0.2.45:49123";
const loopback = "http://127.0.0.1:49124";
const app = await loadPluginApp(() => import("./app"));
const disposers: (() => void | Promise<void>)[] = [];

Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

afterEach(async () => {
  cleanup();
  for (const dispose of disposers.splice(0).reverse()) await dispose();
});

async function fixture() {
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    appUrl: browserOrigin,
    loopbackBaseUrl: loopback,
    experiments: [EXPERIMENT_KEY],
  });
  const resourceListener = await listen();
  disposers.push(() => resourceListener.close());
  const issuerListener = await listen();
  disposers.push(() => issuerListener.close());
  const resource = resourceListener.origin + "/mcp";
  const server = createFakeServer({ mode: "modern", name: "Example" });
  disposers.push(() => server.close());
  const issuer = createFakeAuthServer({
    issuer: issuerListener.origin,
    resource,
  });
  issuerListener.handle(issuer.fetch);
  resourceListener.handle(
    protectServer({ url: resource, fetch: server.fetch }, issuer).fetch,
  );
  host.harness.sdk.stub("projects.list", () => []);
  activate(host.bb);
  disposers.push(() => host.harness.lifecycle.dispose());
  const added = await host.harness.behavior.runCli([
    "add",
    resource,
    "--name",
    "Example",
  ]);
  expect(added.stdout).toContain("needs you to sign in");
  const rpc = (method: string, input: unknown) =>
    host.harness.behavior.callRpc(method, input);
  const listed = (await rpc("connections.list", null)) as {
    connections: { id: string }[];
  };
  expect(listed.connections).toHaveLength(1);
  return { rpc, id: listed.connections[0]!.id, resource };
}

it.each(["Settings", "thread card"])(
  "%s starts OAuth and shows the paste field on non-loopback HTTP",
  async (surface) => {
    jsdom.reconfigure({ url: browserOrigin });
    const { rpc, id, resource } = await fixture();
    let signInError: { code: unknown; message: string } | null = null;
    const options = {
      rpc: {
        "connections.list": () => rpc("connections.list", null),
        "connections.test": (input: unknown) => rpc("connections.test", input),
        "tools.list": () => ({ tools: [], failed: [] }),
        "connections.signIn": async (input: unknown) => {
          try {
            return await rpc("connections.signIn", input);
          } catch (error) {
            if (error instanceof Error) {
              signInError = {
                code: Reflect.get(error, "code"),
                message: error.message,
              };
            }
            throw error;
          }
        },
      },
      openUrl: () => true,
    };
    const settings = app.settingsSections.find(
      (slot) => slot.id === "connections",
    )!;
    const card = app.pendingInteractions.find((slot) => slot.id === "sign-in")!;
    const view =
      surface === "Settings"
        ? renderSlot(settings, {}, options)
        : renderSlot(
            card,
            {
              interaction: {
                id: "pint_example",
                threadId: "thr_example",
                title: "Example",
                payload: {
                  connectionId: id,
                  name: "Example",
                  address: resource,
                  reason: null,
                  need: "sign_in",
                } as never,
                createdAt: 0,
                expiresAt: null,
              },
              submit: async () => {},
              cancel: async () => {},
            },
            options,
          );
    if (surface === "Settings") {
      fireEvent.click(
        await view.findByRole("button", { name: "Open Example" }),
      );
    }
    fireEvent.click(
      await view.findByRole("button", { name: "Sign in to Example" }),
    );
    await waitFor(() =>
      expect({
        signInError,
        opened: view.inspection.navigateCalls.some(
          ({ method }) => method === "openUrl",
        ),
        hasPasteField:
          view.queryByLabelText("Paste the address the browser ended on") !==
          null,
      }).toEqual({ signInError: null, opened: true, hasPasteField: true }),
    );
  },
);

it("the real RPC can complete a fake OAuth sign-in when origin is absent", async () => {
  const { rpc, id } = await fixture();
  const result = signInStartSchema.parse(
    await rpc("connections.signIn", { connection: id }),
  );
  expect(result.status).toBe("open");
  if (result.status !== "open")
    throw new Error("expected an authorization URL");
  const auth = new URL(result.authorizationUrl);
  expect(new URL(auth.searchParams.get("redirect_uri")!).origin).toBe(loopback);
  const approved = await fetch(auth, { redirect: "manual" });
  const callbackUrl = approved.headers.get("location");
  expect(callbackUrl).not.toBeNull();
  await expect(
    rpc("connections.finishSignIn", { callbackUrl }),
  ).resolves.toEqual({ connection: id });
});
