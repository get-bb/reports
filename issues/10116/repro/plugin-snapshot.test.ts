import { renameSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeTempDir } from "@bb/test-helpers";
import { expect, it } from "vitest";
import { extractServerArchive, writeServerArchive } from "../src/index.js";

it.each(["files", "secrets"])(
  "archives the planned plugin %s bytes across a replacement",
  async (directory) => {
    const root = await makeTempDir();
    const sourcePath = join(root, "current");
    const pending = join(root, "pending");
    const archivePath = `plugins/docs/${directory}/sync/cursor`;
    const outPath = join(root, "export.tgz");
    await writeFile(sourcePath, "revision 1");
    await writeFile(pending, "revision 2");

    await writeServerArchive({
      outPath,
      files: [{ archivePath, sourcePath }],
      // The writer requests manifest metadata after planning all entries.
      get manifest() {
        renameSync(pending, sourcePath);
        return {
          createdAt: Date.now(),
          bbVersion: "test",
          protocolVersion: 1,
          migrationCount: 0,
          sourceDataDir: root,
          sourceServerHostId: null,
          serverMoveExperiment: true,
        };
      },
    });

    const destinationDir = join(root, "unpacked");
    await extractServerArchive({ archivePath: outPath, destinationDir });
    expect(await readFile(sourcePath, "utf8")).toBe("revision 2");
    expect(
      await readFile(join(destinationDir, "files", archivePath), "utf8"),
    ).toBe("revision 1");
  },
);
