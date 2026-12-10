import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createHostWatcher } from "@bb/host-watcher";
import { initRepo, makeTempDir } from "@bb/test-helpers";
import { expect, it, vi } from "vitest";
import { WatchManager } from "./watch-manager.js";

const execFileAsync = promisify(execFile);

it.each([
  { location: "repository root", relativeCwd: "." },
  { location: "nested directory", relativeCwd: "nested" },
])(
  "reports index-only changes from a $location workspace",
  async ({ relativeCwd }) => {
    const root = await fs.realpath(
      await initRepo(await makeTempDir("bb-index-watch-"), { commit: false }),
    );
    const git = (args: string[]) => execFileAsync("git", args, { cwd: root });
    const relativeFile = "nested/module.txt";
    const file = path.join(root, relativeFile);
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, "before\n");
    await git(["add", "--", relativeFile]);
    await git(["commit", "-qm", "Add fixture"]);
    await fs.writeFile(file, "after\n");

    const onWorkspaceStatusChanged = vi.fn();
    const onWorkspaceMetadataChanged = vi.fn();
    const onWorkspaceStatusWatchError = vi.fn();
    const manager = new WatchManager({
      hostWatcher: createHostWatcher(),
      onWorkspaceStatusChanged,
      onWorkspaceMetadataChanged,
      onWorkspaceStatusWatchError,
    });
    const statusEvent = {
      environmentId: "env-index",
      changeKinds: ["work-status-changed"],
    };
    try {
      await manager.replaceWatchSet({
        generation: 1,
        workspaceTargets: [
          {
            environmentId: statusEvent.environmentId,
            workspaceContext: { workspacePath: path.join(root, relativeCwd) },
            mergeBaseBranch: null,
          },
        ],
        threadStorageTargets: [],
      });

      // Initial metadata means the daemon has read its baseline fingerprints.
      await vi.waitFor(
        () => {
          expect(onWorkspaceStatusWatchError).not.toHaveBeenCalled();
          expect(onWorkspaceStatusChanged).toHaveBeenCalledWith(statusEvent);
          expect(onWorkspaceMetadataChanged).toHaveBeenCalledWith(
            expect.objectContaining({
              workspace: expect.objectContaining({
                isGitRepo: true,
                branchName: "main",
              }),
            }),
          );
        },
        { timeout: 4_000 },
      );
      onWorkspaceStatusChanged.mockClear();

      await git(["add", "--", relativeFile]);
      expect(
        (await git(["diff", "--cached", "--name-only"])).stdout.trim(),
      ).toBe(relativeFile);
      expect(await fs.readFile(file, "utf8")).toBe("after\n");

      await vi.waitFor(
        () => {
          expect(onWorkspaceStatusWatchError).not.toHaveBeenCalled();
          expect(onWorkspaceStatusChanged).toHaveBeenCalledWith(statusEvent);
        },
        { timeout: 4_000 },
      );
    } finally {
      await manager.shutdown();
    }
  },
);
