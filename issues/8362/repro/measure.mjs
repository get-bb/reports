import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const load = (file) => import(pathToFileURL(resolve(file)).href);
const queries = await load("packages/db/src/data/events.ts");
const { createMigratedConnection } = await load("packages/db/src/testing.ts");
const { ensurePersonalProject } = await load("packages/db/src/data/projects.ts");
const { createThread } = await load("packages/db/src/data/threads.ts");
const { noopNotifier } = await load("packages/db/src/notifier.ts");
const cases = [
  ["latest sequence control", (db, threadId) => queries.getLatestThreadSequence(db, { threadId })],
  ["high-water mark", (db, threadId) => queries.getHighWaterMarks(db, [threadId])],
  ["active turn", (db, threadId) => queries.getActiveStoredTurnId(db, threadId)],
  ["earlier stop", (db, threadId) => queries.isTurnAimedAtByEarlierStop(db, { threadId, turnId: "missing-turn" })],
  ["latest request", (db, threadId) => queries.getLastStoredTurnRequestEvent(db, threadId)],
  ["provider identity", (db, threadId) => queries.getStoredProviderSession(db, threadId)],
  ["open accepted inputs", (db, threadId) => queries.listOpenTurnInputAcceptedRowsByThreadIds(db, { threadIds: [threadId] })],
];
console.log(JSON.stringify({ node: process.version, callsPerCase: 500 }));
for (const [name, read] of cases) {
  const db = createMigratedConnection();
  try {
    const project = ensurePersonalProject(db);
    const thread = createThread(db, noopNotifier, { projectId: project.id, providerId: "codex", status: "idle" });
    let prepares = 0;
    const original = db.$client.prepare;
    db.$client.prepare = function (...parameters) {
      prepares += 1;
      return original.apply(this, parameters);
    };
    const started = performance.now();
    for (let iteration = 0; iteration < 500; iteration += 1) read(db, thread.id);
    console.log(JSON.stringify({ name, prepares, milliseconds: Number((performance.now() - started).toFixed(2)) }));
  } finally {
    db.$client.close();
  }
}
