import Database from "better-sqlite3";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startWalCheckpointer } from "../src/wal-checkpointer.js";

it("reclaims a large WAL after a reader leaves, even when all frames were copied", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bb-wal-reclaim-"));
  const path = join(dir, "data.db");
  const writer = new Database(path);
  const warnings: string[] = [];
  const checkpointer = startWalCheckpointer({
    logger: {
      info() {},
      warn(_fields, message) {
        warnings.push(message);
      },
    },
  });
  let reader: Database.Database | undefined;
  try {
    writer.pragma("page_size = 512");
    writer.pragma("journal_mode = WAL");
    writer.pragma("wal_autocheckpoint = 0");
    writer.exec("CREATE TABLE entries (payload BLOB)");
    writer.exec(`
      WITH RECURSIVE n(i) AS (
        VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 4600
      )
      INSERT INTO entries SELECT zeroblob(400) FROM n
    `);

    const walPath = path + "-wal";
    const highWaterBytes = statSync(walPath).size;
    expect(highWaterBytes).toBeGreaterThan(4096 * (512 + 24));
    // This snapshot includes the entire burst. PASSIVE can copy every frame,
    // but resetting the WAL still requires this reader to let go.
    reader = new Database(path, { readonly: true });
    reader.exec("BEGIN");
    expect(reader.prepare("SELECT count(*) FROM entries").pluck().get()).toBe(
      4600,
    );

    const started = performance.now();
    checkpointer.attach(writer);
    await checkpointer.checkpoint(writer);
    expect(performance.now() - started).toBeLessThan(2000);
    const [frames] = writer.pragma("wal_checkpoint(NOOP)") as {
      log: number;
      checkpointed: number;
    }[];
    expect(frames?.log).toBeGreaterThan(4096);
    expect(frames?.checkpointed).toBe(frames?.log);
    expect(statSync(walPath).size).toBe(highWaterBytes);

    reader.exec("COMMIT");
    // No new writes or explicit checkpoint requests should be needed.
    await expect.poll(() => statSync(walPath).size, { timeout: 2000 }).toBe(0);
    expect(writer.prepare("SELECT count(*) FROM entries").pluck().get()).toBe(
      4600,
    );
    expect(warnings).toEqual([]);
  } finally {
    reader?.close();
    await checkpointer.stop();
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
