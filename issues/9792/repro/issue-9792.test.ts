import { expect, it, vi } from "vitest";
import { createDirectDeviceAuth } from "../device-auth/direct-device-auth";
import { generateDevicePrivateJwk } from "../device-auth/device-key";
import { nodeDeviceCrypto } from "../device-auth/fake-dpop-server";
import { createProfileClientRegistry } from "../sdk/client-registry";
import { resolveShellScreenState } from "../shell/shell-state";
import {
  createActiveProfileConnector,
  DEVICE_BROWSER_SESSION_RETRY_MS,
} from "./active-profile-connector";

it.each([
  ["HTML 401", 401, "retry", 2],
  ["HTML 503", 503, "retry", 2],
  ["bb unauthenticated", 401, "re-pair", 1],
] as const)("%s on direct startup", async (label, status, action, attempts) => {
  vi.useFakeTimers();
  const serverUrl = "https://mobile.invalid";
  const record = {
    privateJwk: generateDevicePrivateJwk(),
    credentialId: "fixture",
    accessToken: "fixture",
    accessTokenExpiresAt: Date.now() + 3_600_000,
  };
  const store = { read: async () => record, write: vi.fn(), remove: vi.fn() };
  const paths: string[] = [];
  const auth = createDirectDeviceAuth({
    profileId: "local",
    serverUrl,
    record,
    store,
    crypto: nodeDeviceCrypto,
    baseFetch: async (input) => {
      paths.push(new URL(String(input)).pathname);
      return label === "bb unauthenticated"
        ? Response.json({ code: "unauthenticated" }, { status })
        : new Response("<p>Gateway</p>", {
            status,
            headers: { "content-type": "text/html" },
          });
    },
  });
  const connector = createActiveProfileConnector({
    registry: createProfileClientRegistry({
      sdk: {
        fetch: async () => {
          throw new Error("Unexpected SDK request");
        },
      },
    }),
    appState: {
      currentState: "active",
      addEventListener: () => ({ remove() {} }),
    },
    cookieStore: { set: async () => true },
    deviceAuthFor: async () => auth,
    createSessionScheduler: () => {
      throw new Error("Unexpected Connect profile");
    },
  });
  try {
    connector.activate({
      mode: "direct",
      id: "local",
      label: "local",
      serverUrl,
      createdAt: 0,
      access: { credentialId: record.credentialId },
    });
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.session.status).toMatch(
        /^(error|auth-required)$/,
      );
    });
    const session = connector.getSnapshot()!.session;
    const screen = resolveShellScreenState({
      storeReady: true,
      hasProfile: true,
      hasAnyProfile: true,
      requiresSession: false,
      session,
      load: { kind: "loading" },
    });
    expect(paths).toEqual(["/api/v1/access/device-browser-sessions"]);
    await vi.advanceTimersByTimeAsync(DEVICE_BROWSER_SESSION_RETRY_MS);
    expect(store.remove).not.toHaveBeenCalled();
    expect(store.write).not.toHaveBeenCalled();
    expect({
      state: session.status,
      screen,
      requests: paths.length,
    }).toMatchObject({
      state: action === "retry" ? "error" : "auth-required",
      screen: {
        action,
        ...(action === "retry"
          ? { detail: expect.stringContaining("HTTP " + status) }
          : {}),
      },
      requests: attempts,
    });
  } finally {
    connector.activate(null);
    vi.useRealTimers();
  }
});
