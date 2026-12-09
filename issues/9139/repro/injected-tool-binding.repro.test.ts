import { expect, it } from "vitest";
import { ACP_UPDATE_METHOD } from "./bridge-protocol.js";
import { createAcpDeltaTranslator } from "./delta-translation.js";

it("preserves a generic tool's identity after an earlier execute-kind bridge invocation", () => {
  const threadId = "binding-repro";
  const translator = createAcpDeltaTranslator();
  translator.configureInjectedTools([{ name: "lookup_note" }]);
  const announce = (update: Record<string, unknown>) =>
    translator.translateAcpEvent(
      {
        jsonrpc: "2.0",
        method: ACP_UPDATE_METHOD,
        params: { threadId, update: { sessionUpdate: "tool_call", ...update } },
      },
      { threadId },
    );

  announce({
    toolCallId: "note-call",
    kind: "execute",
    status: "in_progress",
    title: "Call lookup_note via MCP",
    rawInput: {
      ServerName: "bb-bridge",
      ToolName: "lookup_note",
      Arguments: { key: "chapter" },
    },
  });
  translator.noteInjectedToolCall(threadId, "lookup_note");

  const next = announce({
    toolCallId: "list-call",
    kind: "other",
    name: "sort_list",
    title: "Sort list",
    status: "pending",
    rawInput: { order: "ascending" },
  }).find((delta) => delta.kind === "item.open");

  expect(next?.item).toEqual({
    type: "tool",
    tool: "sort_list",
    args: { order: "ascending" },
  });
});
