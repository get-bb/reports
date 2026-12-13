import { expect, it } from "vitest";
import { z } from "zod";
import { createTestRig } from "../testing/harness.js";

it.each(["legacy", "modern"] as const)(
  "%s clients receive upstream guidance in the aggregate",
  async (era) => {
    const rig = createTestRig({ servers: { lake: "modern" } });
    try {
      const client = await rig.connect({ era, view: { kind: "aggregate" } });
      expect((await client.listTools()).tools.map((t) => t.name)).toContain(
        "lake__echo",
      );
      expect(client.getInstructions()).toContain("Instructions of lake.");
    } finally {
      await rig.close();
    }
  },
);

it.each(["legacy", "modern"] as const)(
  "%s clients see changed instructions after discovery expires",
  async (era) => {
    const rig = createTestRig({ servers: { lake: "modern" } });
    try {
      const server = rig.servers.lake;
      if (!server) throw new Error("Missing fixture");
      const original = server.fetch;
      let guidance = "First revision";
      let probes = 0;
      server.fetch = async (resource, init) => {
        const request = new Request(resource, init);
        const response = await original(request);
        if (request.headers.get("mcp-method") !== "server/discover")
          return response;
        probes++;
        const body = z
          .looseObject({ result: z.looseObject({ instructions: z.string() }) })
          .parse(await response.json());
        return Response.json(
          {
            ...body,
            result: { ...body.result, ttlMs: 0, instructions: guidance },
          },
          { headers: response.headers },
        );
      };
      const view = { kind: "connection", slug: "lake" } as const;
      const first = await rig.connect({ era, view });
      expect(first.getInstructions()).toBe("First revision");
      guidance = "Second revision";
      const second = await rig.connect({ era, view });
      expect({ text: second.getInstructions(), probes }).toEqual({
        text: "Second revision",
        probes: 2,
      });
    } finally {
      await rig.close();
    }
  },
);
