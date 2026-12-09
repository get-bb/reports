import { advanceThreadPruning } from "@bb/db";
import { expect, it } from "vitest";
import { getTimelineGroupingContext } from "../../../src/services/threads/timeline-context-order.js";
import { recordStatementExecutions } from "../../helpers/statement-executions.js";
import {
  appendRows,
  withTestThread,
  type RowSpec,
} from "../../helpers/timeline-cache-fixture.js";

it("does not reselect grouping rows after pruning a resolved message", () => {
  withTestThread((fixture) => {
    const { db, thread } = fixture;
    function messageDelta(delta: string): RowSpec {
      return {
        type: "item/agentMessage/delta",
        turnId: "example-turn",
        itemId: "reply",
        itemKind: "agentMessage",
        data: { delta },
      };
    }

    const maxSeq = appendRows(fixture, [
      { type: "turn/started", turnId: "example-turn" },
      messageDelta("part one"),
      messageDelta("part two"),
    ]);
    const args = { threadId: thread.id, sequenceStart: 1, maxSeq };
    const warm = getTimelineGroupingContext(db, args);

    appendRows(fixture, [
      {
        type: "item/completed",
        turnId: "example-turn",
        itemId: "reply",
        itemKind: "agentMessage",
        data: { item: { text: "part onepart two" } },
      },
    ]);
    expect(getTimelineGroupingContext(db, args)).toBe(warm);

    let removed = 0;
    for (let batch = 0; batch < 20 && removed === 0; batch++) {
      const result = advanceThreadPruning(db, { threadId: thread.id });
      if (result.removed > 0) expect(result.policy).toBe("resolved-items");
      removed += result.removed;
    }
    expect(removed).toBeGreaterThan(0);

    const statements = recordStatementExecutions(db.$client, () => {
      expect(getTimelineGroupingContext(db, args)).toEqual(warm);
    });
    const groupingReads = statements.filter(({ sql }) =>
      sql.includes("AS clientRequestId"),
    );
    expect(groupingReads.length, "grouping row reads after pruning").toBe(0);
    expect(getTimelineGroupingContext(db, args)).toBe(warm);
  });
});
