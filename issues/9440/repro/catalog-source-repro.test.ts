import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createEchoModels } from "../echo-model.js";
import { createAgentModels } from "../models.js";
import { createSignIns } from "./service.js";

const release = "gpt-6.4-astra-fixture";
const payload = {
  models: [
    {
      slug: release,
      display_name: "Catalog-only Astra Fixture",
      description: "Synthetic listing; no live account needed",
      visibility: "list",
      supported_in_api: true,
    },
  ],
};

it("offers catalog-only models to both ChatGPT sign-ins", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".catalog-repro-"));
  const poolHits: string[] = [];
  const pool = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://fixture").pathname;
    poolHits.push(path);
    if (request.method !== "GET" || path !== "/v1/models") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(payload));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      pool.once("error", reject);
      pool.listen(0, "127.0.0.1", resolve);
    });
    const { port } = pool.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const get = globalThis.fetch;
    const directHits: string[] = [];
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        if (url.origin === baseUrl) return get(input, init);
        if (
          url.hostname === "chatgpt.com" &&
          url.pathname.endsWith("/codex/models")
        ) {
          directHits.push(url.pathname);
          return Response.json(payload);
        }
        throw new Error("Unexpected outbound request in offline reproduction");
      },
    );

    const response = await fetch(`${baseUrl}/v1/models`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(payload);
    poolHits.length = 0;

    const signIns = createSignIns({
      directory,
      agentName: "catalog-repro",
      standInUrl: "",
      accountPool: {
        present: async () => true,
        ask: async () => ({ kind: "routed", baseUrl, token: "fixture-pool" }),
      },
    });
    const direct = "openai-codex";
    const pooled = "account-pool-codex";
    const synthetic = {
      type: "oauth" as const,
      access: "fixture-access",
      refresh: "fixture-refresh",
      expires: Date.now() + 3600_000,
    };
    await signIns.store.put(direct, synthetic);
    await signIns.store.put(pooled, { ...synthetic, baseUrl });
    const agent = createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => false,
      providers: signIns.providers,
      store: signIns.store,
    });
    const offered = () => {
      const { models, selectedOnlyModels } = agent.listCatalog();
      return [...models, ...selectedOnlyModels].map(({ id }) => id);
    };

    // This registers the real BB sign-in providers and checks sign-in filtering
    // didn't hide either lane. 6.3 is the one-off entry already on this base.
    expect(offered()).toEqual(
      expect.arrayContaining([
        `${direct}/gpt-6.3-astra`,
        `${pooled}/gpt-6.3-astra`,
      ]),
    );
    // Give the underlying library an explicit refresh opportunity as a probe;
    // the production catalog-list path doesn't call it.
    const refreshed = await agent.models.refresh({
      providers: [direct, pooled],
      force: true,
    });
    expect([...refreshed.errors.keys()]).toEqual([]);
    const ids = offered();
    expect({
      direct: ids.includes(`${direct}/${release}`),
      pooled: ids.includes(`${pooled}/${release}`),
      directCatalogQueried: directHits.length > 0,
      poolCatalogQueried: poolHits.length > 0,
    }).toEqual({
      direct: true,
      pooled: true,
      directCatalogQueried: true,
      poolCatalogQueried: true,
    });
  } finally {
    vi.unstubAllGlobals();
    if (pool.listening) {
      await new Promise<void>((resolve, reject) => {
        pool.close((error) => (error ? reject(error) : resolve()));
        pool.closeAllConnections();
      });
    }
    await rm(directory, { recursive: true, force: true });
  }
});
