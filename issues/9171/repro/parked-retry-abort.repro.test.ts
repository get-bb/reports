import { isInputRequiredResult } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { expect, it } from "vitest";
import { createSecretBox } from "../secrets.js";
import { createFakeServer } from "../testing/fake-server.js";
import { ANONYMOUS } from "../testing/harness.js";
import { Interactor } from "./interact.js";
import type { Caller, Operation } from "./interact.js";
import { createRequestStateCodec } from "./request-state.js";
import { NO_INPUT, Upstream } from "./upstream.js";

it("forwards the resumed request's abort to the original MCP call", async () => {
  const server = createFakeServer({ mode: "legacy" });
  const upstream = new Upstream(
    {
      id: "fixture",
      slug: "fixture",
      name: "Fixture",
      url: server.url,
      headers: {},
      era: "legacy",
    },
    {
      clientInfo: { name: "abort repro", version: "1" },
      declares: { ...NO_INPUT, elicitation: true },
      watchCatalog: false,
      requestTimeoutMs: 3_000,
      fetch: server.fetch,
      onCatalogChanged: () => {},
      onClosed: () => {},
      log: () => {},
    },
  );
  const interactor = new Interactor<CallToolResult>({
    method: "tools/call",
    codec: createRequestStateCodec(createSecretBox(Buffer.alloc(32))),
    askUser: undefined,
    parkTtlMs: 3_000,
    requestTimeoutMs: 3_000,
    log: () => {},
  });
  const initial: Caller = {
    principal: ANONYMOUS,
    era: "modern",
    elicitation: true,
    sampling: false,
    roots: false,
    signal: new AbortController().signal,
  };
  let operationSignal: AbortSignal | undefined;
  const params = { name: "ask_color", arguments: {} };
  const operation: Operation<CallToolResult> = {
    params,
    run: (client, _retry, options) => {
      operationSignal = options.signal;
      return client.callTool(params, options);
    },
  };

  try {
    const parked = await interactor.run(upstream, operation, initial);
    if (!isInputRequiredResult(parked) || !parked.requestState) {
      throw new Error("expected a parked call");
    }
    expect(interactor.parkedCount).toBe(1);
    expect(parked.inputRequests?.question?.method).toBe("elicitation/create");
    expect(operationSignal?.aborted).toBe(false);

    const retry = new AbortController();
    const resumed = interactor.run(upstream, operation, {
      ...initial,
      signal: retry.signal,
      retry: {
        requestState: parked.requestState,
        inputResponses: {
          question: { action: "accept", content: { color: "blue" } },
        },
      },
    });
    expect(interactor.parkedCount).toBe(0);
    const reason = new Error("retry was cancelled");
    retry.abort(reason);
    const observed = {
      aborted: operationSignal?.aborted,
      sameReason: operationSignal?.reason === reason,
      outcome: await resumed.then(
        (result) => ({ returned: result }),
        () => "rejected",
      ),
    };

    expect(initial.signal.aborted).toBe(false);
    expect(observed).toEqual({
      aborted: true,
      sameReason: true,
      outcome: "rejected",
    });
  } finally {
    interactor.close();
    await upstream.close();
    await server.close();
  }
});
