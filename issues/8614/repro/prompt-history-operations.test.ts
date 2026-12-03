import { createPromptHistoryEntry } from "@bb/db";
import { promptHistoryListResponseSchema } from "@bb/server-contract";
import { expect, it, vi } from "vitest";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("does not look up hosts or prepare history SQL on warm text-only requests", async () => {
  await withTestHarness(
    { seedFirstPartyProviders: false },
    async ({ app, db, deps }) => {
      const prepared: string[] = [];
      const executed: string[] = [];
      const prepare = db.$client.prepare.bind(db.$client);
      const spy = vi.spyOn(db.$client, "prepare").mockImplementation((sql) => {
        prepared.push(sql);
        const statement = prepare(sql);
        if (statement.reader) {
          for (const method of ["all", "get"] as const) {
            const read = statement[method].bind(statement);
            statement[method] = (...params) => {
              executed.push(sql);
              return read(...params);
            };
          }
        }
        return statement;
      });

      try {
        const { host } = seedHostSession(deps);
        const { project } = seedProjectWithSource(deps, { hostId: host.id });
        for (let index = 0; index < 25; index += 1) {
          const environment = seedEnvironment(deps, {
            hostId: host.id,
            projectId: project.id,
            path: `/tmp/prompt-history-fixture-${index}`,
          });
          const thread = seedThread(deps, {
            projectId: project.id,
            environmentId: environment.id,
          });
          for (const requestSequence of [1, 2]) {
            createPromptHistoryEntry(db, {
              projectId: project.id,
              threadId: thread.id,
              scope: "project",
              requestSequence,
              createdAt: 1_000 + index + 25 * requestSequence,
              input: textInput(`text ${index}/${requestSequence}`),
            });
          }
        }

        async function request(path: string): Promise<unknown> {
          const response = await app.request(path);
          expect(response.status, path).toBe(200);
          return response.json();
        }

        const cursorPage = promptHistoryListResponseSchema.parse(
          await request("/api/v1/prompt-history?limit=25"),
        );
        expect(cursorPage.nextCursor).toBeTruthy();
        const cases = [
          {
            name: "project",
            path: `/api/v1/projects/${project.id}/prompt-history?limit=50`,
            entries: 50,
          },
          {
            name: "global",
            path: "/api/v1/prompt-history?limit=50",
            entries: 50,
          },
          {
            name: "global with cursor",
            path: `/api/v1/prompt-history?limit=25&cursor=${cursorPage.nextCursor}`,
            entries: 25,
          },
        ];

        for (const route of cases) {
          const warm = await request(route.path);
          prepared.length = 0;
          executed.length = 0;
          const body = await request(route.path);
          expect(body).toEqual(warm);
          const entries = Array.isArray(body)
            ? body
            : promptHistoryListResponseSchema.parse(body).entries;
          expect(entries).toHaveLength(route.entries);
          const sql = {
            threadReads: executed.filter((query) =>
              /\bfrom "threads"/i.test(query),
            ).length,
            environmentReads: executed.filter((query) =>
              /\bfrom "environments"/i.test(query),
            ).length,
            historyReads: executed.filter((query) =>
              /\bfrom "prompt_history_entries"/i.test(query),
            ).length,
            historyPrepares: prepared.filter((query) =>
              /\bfrom "prompt_history_entries"/i.test(query),
            ).length,
          };
          console.log(`${route.name}: ${JSON.stringify(sql)}`);
          expect.soft(sql, route.name).toEqual({
            threadReads: 0,
            environmentReads: 0,
            historyReads: 1,
            historyPrepares: 0,
          });
        }
      } finally {
        spy.mockRestore();
      }
    },
  );
});
