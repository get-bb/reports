import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { listHostFiles } from "./host-files.js";

it.each(["", "notes"])(
  "stops reading directories after cancellation (query: %j)",
  async (query) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bb-cancel-listing-"));
    const controller = new AbortController();
    const readDirectory = fs.readdir;
    try {
      await fs.mkdir(path.join(root, "docs"));
      await fs.mkdir(path.join(root, "examples"));
      await fs.writeFile(path.join(root, "docs", "notes.md"), "fixture");
      const readdir = vi
        .spyOn(fs, "readdir")
        .mockImplementationOnce(async (dir, options) => {
          const entries = await readDirectory(dir, options);
          controller.abort();
          return entries;
        });

      const result = listHostFiles(
        {
          type: "host.list_files",
          path: root,
          followRootSymlink: false,
          includeHidden: false,
          respectGitIgnore: false,
          excludeNames: [],
          limit: 20,
          ...(query ? { query } : {}),
        },
        controller.signal,
      );
      await expect(result).rejects.toMatchObject({ code: "cancelled" });
      expect(
        readdir.mock.calls
          .slice(1)
          .map(([dir]) => path.basename(String(dir)))
          .sort(),
      ).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);
