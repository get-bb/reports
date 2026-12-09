import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { listHostFiles, listHostPaths } from "./host-files.js";

const roots: string[] = [];

async function createRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bb-discovery-abort-"));
  roots.push(root);
  return root;
}

function listingOptions() {
  return {
    followRootSymlink: false,
    includeHidden: false,
    respectGitIgnore: false,
    excludeNames: [],
    limit: 20,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    roots
      .splice(0)
      .map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

it("does not inspect the root for an already cancelled file query", async () => {
  const root = await createRoot();
  const lstat = vi.spyOn(fs, "lstat");

  await expect(
    listHostFiles(
      {
        ...listingOptions(),
        type: "host.list_files",
        path: root,
        query: "readme",
      },
      AbortSignal.abort(),
    ),
  ).rejects.toMatchObject({ code: "cancelled" });

  expect(lstat).not.toHaveBeenCalled();
});

it("does not descend further when cancellation arrives during a directory read", async () => {
  const root = await createRoot();
  await fs.mkdir(path.join(root, "docs", "archive"), { recursive: true });
  const controller = new AbortController();
  const readDirectory = fs.readdir;
  const readNames: string[] = [];
  vi.spyOn(fs, "readdir").mockImplementation(async (dir, options) => {
    const name = path.basename(String(dir));
    readNames.push(name);
    const entries = await readDirectory(dir, options);
    if (name === "docs") controller.abort();
    return entries;
  });

  await expect(
    listHostPaths(
      {
        ...listingOptions(),
        type: "host.list_paths",
        rootPaths: [root],
        includeFiles: true,
        includeDirectories: true,
      },
      controller.signal,
    ),
  ).rejects.toMatchObject({ code: "cancelled" });

  expect(readNames).toEqual([path.basename(root), "docs"]);
});
