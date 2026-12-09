import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  createConnection,
  createEnvironment,
  createProject,
  createThread,
  linkThreadEnvironment,
  migrate,
  noopNotifier,
  setEnvironmentColumns,
  upsertHost,
} from "@bb/db";
import { expect, it } from "vitest";
import { notifyThreadsOfWorkEnvironmentChanges } from "../../../src/services/threads/thread-work-environment-changes.js";
import { NotificationHub } from "../../../src/ws/hub.js";

it("does a bounded number of environment-link reads per broadcast", () => {
  const dir = mkdtempSync(join(process.cwd(), ".environment-fanout-repro-"));
  let reads = 0;
  const observer = {
    observeFirstExecution(sql: string) {
      if (
        /^select\b/i.test(sql) &&
        sql.includes('"thread_environment_links"')
      ) {
        reads++;
      }
    },
  };
  const db = createConnection(join(dir, "fixture.db"), {
    queryPlanObserver: () => observer,
  });

  try {
    migrate(db);
    const hostId = upsertHost(db, noopNotifier, { name: "fixture" }).id;
    const projectId = createProject(db, noopNotifier, {
      name: "fixture",
      source: { type: "local_path", hostId, path: "/fixture" },
    }).project.id;
    const makeEnvironment = () =>
      createEnvironment(db, noopNotifier, {
        projectId,
        hostId,
        status: "ready",
        providerOwnsPath: false,
      }).id;
    const shared = makeEnvironment();
    const threadIds = Array.from({ length: 50 }, () => {
      const { id: threadId } = createThread(db, noopNotifier, {
        projectId,
        providerId: "bb-harness",
      });
      for (const environmentId of [
        shared,
        ...Array.from({ length: 4 }, makeEnvironment),
      ]) {
        linkThreadEnvironment(db, {
          threadId,
          environmentId,
          origin: "attached",
        });
      }
      return threadId;
    });

    const hub = new NotificationHub();
    notifyThreadsOfWorkEnvironmentChanges({ db, hub });
    const invalidated: string[] = [];
    hub.onChangedMessage((message) => {
      if (
        message.entity === "thread" &&
        message.id !== undefined &&
        message.changes.includes("environment-changed")
      ) {
        invalidated.push(message.id);
      }
    });

    hub.notifyEnvironment(shared, ["metadata-changed"]);
    expect(invalidated.splice(0).sort()).toEqual(threadIds.slice().sort());

    const durations: number[] = [];
    const metadataReads = Array.from({ length: 100 }, () => {
      const before = reads;
      const start = performance.now();
      hub.notifyEnvironment(shared, ["metadata-changed"]);
      durations.push(performance.now() - start);
      return reads - before;
    });
    expect(invalidated).toEqual([]);

    setEnvironmentColumns(db, shared, { status: "provisioning" });
    const beforeStatus = reads;
    hub.notifyEnvironment(shared, ["status-changed"]);
    const statusReads = reads - beforeStatus;
    expect(invalidated.sort()).toEqual(threadIds.slice().sort());

    const ordered = durations.slice().sort((a, b) => a - b);
    const median = (ordered[49]! + ordered[50]!) / 2;
    const total = durations.reduce((sum, duration) => sum + duration, 0);
    console.log(
      `50 linked threads; 100 warm metadata broadcasts: ` +
        `${Math.min(...metadataReads)}–${Math.max(...metadataReads)} reads each; ` +
        `status change: ${statusReads} reads; ` +
        `median/p95/total synchronous hub wall time: ` +
        `${median.toFixed(3)}/${ordered[94]!.toFixed(3)}/${total.toFixed(3)} ms`,
    );
    expect
      .soft(Math.max(...metadataReads), "warm metadata reads")
      .toBeLessThanOrEqual(2);
    expect.soft(statusReads, "status-change reads").toBeLessThanOrEqual(2);
  } finally {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
