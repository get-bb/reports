import type {
  TimelineConversationRow,
  TimelineToolWorkRow,
} from "@bb/server-contract";
import { expect, it } from "vitest";
import {
  buildTimelineViewRows,
  createTimelineViewRowsCache,
} from "../src/timeline-view.js";

function base(id: string, seq: number) {
  return {
    id,
    threadId: "thread",
    turnId: "turn",
    sourceSeqStart: seq,
    sourceSeqEnd: seq,
    startedAt: seq,
    createdAt: seq,
  };
}

function tool(seq: number): TimelineToolWorkRow {
  return {
    ...base(`work-${seq}`, seq),
    kind: "work",
    workKind: "tool",
    status: "completed",
    callId: `call-${seq}`,
    toolName: "Lookup",
    toolArgs: {},
    output: "result",
    completedAt: seq,
    approvalStatus: null,
  };
}

function message(seq: number, text: string): TimelineConversationRow {
  return {
    ...base("message", seq),
    kind: "conversation",
    role: "assistant",
    messageSeq: seq,
    text,
    attachments: null,
    turnRequest: null,
  };
}

it.each([
  { mode: "closed step", kind: "step-summary", rollUp: false, closed: true },
  { mode: "plain bundle", kind: "bundle-summary", rollUp: false, closed: false },
  { mode: "rolled-up bundle", kind: "bundle-summary", rollUp: true, closed: false },
] as const)("reuses the unchanged $mode summary after a message delta", ({
  kind, rollUp, closed,
}) => {
  const cache = createTimelineViewRowsCache();
  const firstTool = tool(2);
  const secondTool = tool(3);
  const build = (text: string) => {
    const assistant = message(closed ? 4 : 1, text);
    return buildTimelineViewRows(
      closed ? [firstTool, secondTool, assistant] : [assistant, firstTool, secondTool],
      { cache, rollUpOpenStep: rollUp },
    );
  };

  const before = build("Part");
  const after = build("Part and more");
  const previous = before[closed ? 0 : 1];
  const current = after[closed ? 0 : 1];

  expect(after[closed ? 1 : 0]).toMatchObject({ text: "Part and more" });
  expect(current).toMatchObject({ kind, children: [firstTool, secondTool] });
  expect(current).toEqual(previous);
  expect(current, "unchanged summary should retain its object identity").toBe(previous);
});
