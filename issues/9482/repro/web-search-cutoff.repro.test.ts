import { afterEach, expect, it, vi } from "vitest";
import { createWebSearchTool, type WebSearchArgs } from "./web-search.js";

const cappedReply = {
  stop_reason: "max_tokens",
  usage: { input_tokens: 1700, output_tokens: 2000 },
  content: [
    {
      type: "text",
      text: "The council approved the first measure and",
      citations: [{ url: "https://minutes.example/item-1", title: "Minutes" }],
    },
  ],
};

async function search(args: WebSearchArgs) {
  return createWebSearchTool(args).tool.execute(
    { query: "What did the council approve?" } as never,
    {} as never,
    {} as never,
  );
}

const claudeOnly: WebSearchArgs["signIn"] = async (provider) =>
  provider === "anthropic"
    ? { type: "oauth", access: "fixture", refresh: "fixture", expires: 0 }
    : undefined;

afterEach(() => vi.useRealTimers());

it("reports the cutoff when no alternate search route is available", async () => {
  const result = await search({
    signIn: claudeOnly,
    keyless: false,
    fetch: async () => Response.json(cappedReply),
  });
  expect(result).toMatchObject({
    isError: true,
    output: [{ type: "text", text: expect.stringMatching(/Claude: .*max_tokens/i) }],
  });
});

it("uses the next search route instead of publishing Claude's partial text", async () => {
  const hosts: string[] = [];
  const result = await search({
    signIn: claudeOnly,
    fetch: async (url) => {
      const { hostname } = new URL(url);
      hosts.push(hostname);
      return hostname === "api.anthropic.com"
        ? Response.json(cappedReply)
        : Response.json({
            result: { content: [{ type: "text", text: "Both measures passed." }] },
          });
    },
  });
  expect(hosts).toEqual(["api.anthropic.com", "mcp.exa.ai"]);
  expect(result).toMatchObject({
    output: [{ type: "text", text: expect.stringContaining("Both measures passed.") }],
    details: { via: "Exa" },
  });
});

it.each(["anthropic", "openrouter"])(
  "includes the current UTC date in the %s search instructions",
  async (route) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-07-09T23:59:00Z"));
    const signIn: WebSearchArgs["signIn"] =
      route === "anthropic"
        ? claudeOnly
        : async (provider) =>
            provider === "openrouter" ? { type: "api_key", key: "fixture" } : undefined;
    let system: unknown;
    await search({
      signIn,
      keyless: false,
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init.body));
        system = body.system ?? body.messages?.find(
          (message: { role: string }) => message.role === "system",
        )?.content;
        return route === "anthropic"
          ? Response.json({
              stop_reason: "end_turn",
              content: [{ type: "text", text: "Both measures passed." }],
            })
          : Response.json({ choices: [{ message: { content: "Both measures passed." } }] });
      },
    });
    expect(JSON.stringify(system)).toContain("2030-07-09");
  },
);
