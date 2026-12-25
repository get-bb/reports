// @vitest-environment jsdom
import { expect, it, afterEach } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  buildThreadTimelineFromEvents,
  startThreadTimelineProjectionFold,
  resumeEventProjectionFold,
  formatThreadTimelineText,
} from "@bb/thread-view";
import {
  buildLoadedTimelineState,
  mergeLoadedTimelineWithLatest,
} from "@bb/client-core";
import {
  createTimelineEventFactory,
  fromRows,
} from "../../../../../../packages/thread-view/test/timeline-test-harness";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT as acceptedClientRequestContext } from "../../../../../../packages/thread-view/src/accepted-client-request-context";
import {
  computeThreadTimelineDelta,
  applyThreadTimelineDelta,
  type ThreadTimelineResponse,
} from "@bb/server-contract";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

afterEach(cleanup);

const threadId = "test-thread";
const turnId = "second";
const thought = { turnId, itemId: "thinking" };
const answer = { turnId, itemId: "response" };
const marker = "UniqueResponse";
const text = marker + "\n\n" + "word ".repeat(1286) + "!";
const e = createTimelineEventFactory({ threadId });
const started = e.assistantCompleted({ ...answer, text: "" });
const events = fromRows([
  e.turnStarted({ turnId, seq: 11 }),
  e.reasoningStarted(thought),
  e.reasoningDelta({ ...thought, delta: "Checking details" }),
  e.reasoningCompleted({ ...thought, text: "Checking details" }),
  {
    ...started,
    type: "item/started",
    id: "response-start",
    seq: 15,
    createdAt: 15,
  },
  ...Array.from({ length: 34 }, (_, i) =>
    e.assistantDelta({
      ...answer,
      delta: text.slice(i * 190, (i + 1) * 190),
      seq: i + 16,
    }),
  ),
  e.assistantCompleted({ ...answer, text }),
  e.turnCompleted({ turnId, status: "completed" }),
]);

it.each([
  ["flat", 1],
  ["collapse", 1],
  ["flat", 22],
  ["collapse", 22],
] as const)(
  "replays a streamed response once in %s mode from prefix %i",
  (completedTurnDisplay, start) => {
    const options = {
      completedTurnDisplay,
      includeDiagnosticOperations: false,
      includeNestedRows: true,
      isLatestPage: true,
      omitSettledDelegationChildRows: false,
      summarizeShellCommands: true,
      threadName: "",
      threadStatus: "active",
      workspaceRoot: null,
    } as const;
    const args = {
      options,
      acceptedClientRequestContext,
      contextWindowEvents: [],
    };
    const fold = startThreadTimelineProjectionFold({
      ...args,
      events: events.slice(0, start),
    });
    let current = buildLoadedTimelineState({
      surfaceKey: threadId,
      historySnapshot: "test",
      latestWindowEndSequence: 11,
      latestRows: [],
      olderCursor: null,
    });
    const client = new QueryClient();
    const view = (active: boolean) => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ThreadTimelineRows
            threadId={threadId}
            timelineRows={current.rows}
            threadRuntimeDisplayStatus={active ? "active" : "idle"}
            initialExpanded={new Set(current.rows.map((row) => row.id))}
          />
        </QueryClientProvider>
      </MemoryRouter>
    );
    let ui = render(view(true));
    let previous: ThreadTimelineResponse | undefined;
    for (let i = start; i < events.length; i++) {
      const prefix = events.slice(0, i + 1);
      expect(resumeEventProjectionFold(fold, [events[i]!])).toBe(true);
      const cold = buildThreadTimelineFromEvents({ ...args, events: prefix });
      const live = buildThreadTimelineFromEvents({
        ...args,
        events: prefix,
        fold,
      });
      expect(live.rows).toEqual(cold.rows);
      const maxSeq = events[i]!.meta.seq;
      const snapshot: ThreadTimelineResponse = {
        ...live,
        completedTurnDisplay,
        maxSeq,
        contextBoundarySeq: null,
        tag: "page-" + maxSeq,
        timelinePage: {
          returnedSegmentCount: 1,
          olderCursor: null,
          historySnapshot: "test",
          olderRowsSourceSeqEnd: null,
        },
      };
      const latestTimeline: ThreadTimelineResponse =
        previous === undefined
          ? snapshot
          : applyThreadTimelineDelta(
              previous,
              computeThreadTimelineDelta(previous, snapshot),
            )!;
      expect(latestTimeline.rows).toEqual(snapshot.rows);
      previous = latestTimeline;
      current = mergeLoadedTimelineWithLatest({
        current,
        latestTimeline,
        surfaceKey: threadId,
      });
      expect(current.rows).toEqual(cold.rows);
      const done = i === events.length - 1;
      ui.rerender(view(!done));
      const copies = ui.container.textContent!.split(marker).length - 1;
      expect(copies).toBeLessThanOrEqual(1);
      if (!done) continue;
      const leaves = current.rows.flatMap((row) =>
        row.kind === "turn" ? (row.children ?? []) : [row],
      );
      expect(leaves).toMatchObject([
        { kind: "system", operationKind: "reasoning" },
        { kind: "conversation", role: "assistant", text },
      ]);
      expect(copies).toBe(1);
      const ids = Array.from(
        ui.container.querySelectorAll("[data-timeline-row-id]"),
        (el) => el.getAttribute("data-timeline-row-id"),
      );
      console.log(JSON.stringify({ completedTurnDisplay, start, ids, copies }));
      expect(ids.indexOf(leaves[0]!.id)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(leaves[1]!.id)).toBeGreaterThan(
        ids.indexOf(leaves[0]!.id),
      );
      ui.unmount();
      ui = render(view(false));
      expect(ui.container.textContent!.split(marker)).toHaveLength(2);
      for (const verbose of [false, true])
        expect(
          formatThreadTimelineText(current.rows, { verbose }).split(marker),
        ).toHaveLength(2);
    }
  },
);
