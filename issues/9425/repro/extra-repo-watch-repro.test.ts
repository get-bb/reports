import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createProjectSourceFolder } from "@bb/db";
import { describe, expect, it, vi } from "vitest";
import { createHostWatcher } from "../../../../packages/host-watcher/src/index.js";
import { WorkspaceReads } from "../../../../plugins/git/host/workspace-reads.js";
import { createReadGenerations } from "../../../../plugins/git/server/generations.js";
import { tagsForEnvironmentChanges } from "../../../../plugins/git/server/invalidation.js";
import { findGitRepos } from "../../../host-daemon/src/command-handlers/find-git-repos.js";
import { WatchManager } from "../../../host-daemon/src/watch-manager.js";
import { hostDaemonServerWsMessageSchema } from "@bb/host-daemon-contract";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import { seedEnvironment, seedHostSession, seedPrimaryHost, seedProjectWithSource } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

async function seedRepo(root: string, filename: string) {
  await mkdir(path.dirname(path.join(root, filename)), { recursive: true });
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "config", "user.name", "Watch fixture");
  git(root, "config", "user.email", "watch-fixture@example.invalid");
  git(root, "config", "commit.gpgsign", "false");
  const file = path.join(root, filename);
  await writeFile(file, "baseline\n");
  git(root, "add", "--", filename);
  git(root, "commit", "-qm", "Seed fixture");
  await writeFile(file, "pending\n");
  return file;
}

function contentLines(patch: string) {
  return patch.split("\n").filter((line) => /^[-+](?![-+])/.test(line));
}

describe("Git refresh for another project repository", () => {
  it("reports ref and work changes for a repo returned by environment discovery", async () => {
    const scratch = path.resolve(import.meta.dirname, "../../../../.slopcop-work");
    await mkdir(scratch, { recursive: true });
    const root = await realpath(await mkdtemp(path.join(scratch, "watch-fixture-")));
    const work = path.join(root, "primary");
    const extra = path.join(root, "secondary");
    try {
      const primaryFile = await seedRepo(work, "nested/main.txt");
      const secondaryFile = await seedRepo(extra, "secondary.txt");
      const workspace = path.dirname(primaryFile);
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps, { id: "host-watch-folders" });
        seedPrimaryHost(harness.deps, host.id);
        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          async handle({ command }) {
            if (command.type !== "host.find_git_repos") throw new Error(command.type);
            return { ok: true, result: await findGitRepos(command) };
          },
        });
        const { project, source } = seedProjectWithSource(harness.deps, { hostId: host.id, path: workspace });
        createProjectSourceFolder(harness.db, harness.hub, {
          projectId: project.id, projectSourceId: source.id, path: extra,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id, projectId: project.id, path: workspace,
        });
        const response = await harness.app.request("/api/v1/environments/" + environment.id + "/repos");
        expect(response.status).toBe(200);
        expect(await readJson(response)).toMatchObject({
          repos: [{ rootPath: work, source: "main" }, { rootPath: extra, source: "folder" }],
        });
        console.log("Discovery: primary and secondary repositories returned");

        responder.unregister();
        const daemonSocket = createMockHubSocket();
        harness.hub.registerDaemon(session.id, host.id, daemonSocket);
        harness.hub.subscribe(createMockHubSocket(), { kind: "environment-detail", environmentId: environment.id });
        const watchSet = daemonSocket.messages.map((message) => hostDaemonServerWsMessageSchema.parse(JSON.parse(message)))
          .find((message) => message.type === "watch-set.replace");
        if (!watchSet) throw new Error("No watch-set message");
        console.log("Watch roots:", watchSet.workspaceTargets.map((target) => path.relative(root, target.workspaceContext.workspacePath)));

        const generations = createReadGenerations(() => true);
        const reads = new WorkspaceReads(extra, root);
        const readPatch = async () => contentLines((await reads.diffPatch({
          target: { type: "uncommitted" }, paths: ["secondary.txt"],
          freshness: generations.freshness(environment.id, true),
          maxBytesPerFile: 65_536, ignoreWhitespace: false,
        }))[0]?.patch ?? "");

        const changes: string[] = [];
        const errors: unknown[] = [];
        const manager = new WatchManager({
          hostWatcher: createHostWatcher(),
          onWorkspaceStatusWatchError: (event) => errors.push(event),
          onWorkspaceStatusChanged({ environmentId, changeKinds }) {
            changes.push(...changeKinds);
            const invalidation = tagsForEnvironmentChanges(environmentId, changeKinds);
            if (invalidation.clearCaches) generations.changed(environmentId, invalidation.refsChanged);
          },
        });
        try {
          await manager.replaceWatchSet(watchSet);
          await vi.waitFor(() => expect(changes).toContain("work-status-changed"), { timeout: 5_000 });
          expect(await readPatch()).toEqual(["-baseline", "+pending"]);

          changes.length = 0;
          git(extra, "commit", "-qam", "Apply pending value");
          await delay(1_500);
          const commitEvents = changes.splice(0);
          console.log("Secondary commit events:", commitEvents);
          expect(git(extra, "diff", "HEAD", "--", "secondary.txt")).toBe("");

          await writeFile(secondaryFile, "new edit\n");
          await delay(1_500);
          const editEvents = changes.splice(0);
          console.log("Secondary edit events:", editEvents);
          const actualGit = contentLines(git(extra, "diff", "HEAD", "--", "secondary.txt"));
          expect(actualGit).toEqual(["-pending", "+new edit"]);

          await writeFile(primaryFile, "primary control\n");
          await vi.waitFor(() => expect(changes).toContain("work-status-changed"), { timeout: 5_000 });
          const refreshed = await readPatch();
          console.log("Primary edit events:", changes);
          console.log("Fresh Git patch:", actualGit, "Host patch after primary refresh:", refreshed);
          expect(errors).toEqual([]);

          expect.soft(commitEvents, "a secondary commit must notify Git refs").toContain("git-refs-changed");
          expect.soft(editEvents, "a secondary edit must notify work status").toContain("work-status-changed");
          expect.soft(refreshed, "post-refresh secondary patch must use its current HEAD").toEqual(actualGit);
        } finally {
          await manager.replaceWatchSet({ generation: watchSet.generation + 1, workspaceTargets: [], threadStorageTargets: [] });
        }
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
});
