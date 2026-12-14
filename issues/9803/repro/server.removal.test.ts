import { z } from "zod";
import { expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

vi.mock("@get-bb/plugin-sdk/process", () => ({
  experimental_execHostFileCallback(
    file: string,
    args: string[],
    _options: object,
    done: (error: Error | null, stdout: string, stderr: string) => void,
  ) {
    if (file === "git") return done(null, "git@github.com:lab/old.git", "");
    if (file !== "gh") throw new Error(file);
    if (args[0] === "auth") return done(null, "", "");
    const name = args.find((arg) => arg.startsWith("name="))?.slice(5);
    const item = (number: number, path: string) => ({
      number,
      title: "Fixture",
      state: "OPEN",
      author: { login: "tester" },
      labels: { nodes: [] },
      assignees: { nodes: [] },
      body: "",
      url: `https://github.com/lab/${name}/${path}/${number}`,
      updatedAt: "2026-01-01T00:00:00Z",
    });
    const repository = {
      hasIssuesEnabled: true,
      openIssues: { nodes: [item(1, "issues")] },
      openPrs: { nodes: [item(2, "pull")] },
      closedIssues: { nodes: [] },
      closedPrs: { nodes: [] },
    };
    done(null, JSON.stringify({ data: { repository } }), "");
  },
}));

it.each(["lab/kept", ""])(
  "drops removed project rows with extraRepos=%s",
  async (extraRepos) => {
    const projects = [
      { id: "p1", sources: [{ type: "local_path", path: "/fixture" }] },
    ];
    const { bb, harness } = createFakePluginHost({
      pluginId: "github",
      settings: { extraRepos },
      sdk: { projects: { list: async () => projects } },
    });
    try {
      await plugin(bb);
      const cli = async (command: string) => {
        const result = await harness.runCli([command, "--json"]);
        expect(result.exitCode).toBe(0);
        return JSON.parse(result.stdout);
      };
      const count = extraRepos ? 1 : 0;
      const remaining = extraRepos ? [extraRepos] : [];
      const rows = () =>
        bb.storage
          .database()
          .prepare("SELECT repo, kind FROM items ORDER BY repo, kind")
          .all();
      const names = (result: unknown) =>
        z
          .object({ items: z.array(z.object({ repo: z.string() })) })
          .parse(result)
          .items.map((item) => item.repo);

      expect(await cli("sync")).toEqual({
        ok: true,
        repos: count + 1,
        items: 2 * (count + 1),
      });
      expect(rows()).toEqual(
        expect.arrayContaining([
          { repo: "lab/old", kind: "issue" },
          { repo: "lab/old", kind: "pr" },
        ]),
      );
      projects.length = 0;
      expect(await cli("sync")).toEqual({
        ok: true,
        repos: count,
        items: 2 * count,
      });
      expect((await cli("repos")).repos).toEqual(
        remaining.map((repo) => ({ repo, projectId: null })),
      );
      const rpc = async (kind: string) => {
        const result = await harness.callRpc("listItems", { kind });
        return names(result);
      };
      expect({
        cache: rows(),
        cliPr: names(await cli("prs")),
        cliIssue: names(await cli("issues")),
        rpcPr: await rpc("pr"),
        rpcIssue: await rpc("issue"),
      }).toEqual({
        cache: remaining.flatMap((repo) => [
          { repo, kind: "issue" },
          { repo, kind: "pr" },
        ]),
        cliPr: remaining,
        cliIssue: remaining,
        rpcPr: remaining,
        rpcIssue: remaining,
      });
    } finally {
      await harness.lifecycle.dispose();
    }
  },
);
