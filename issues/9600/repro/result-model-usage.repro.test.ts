import { describe, expect, it } from "vitest";
import { createClaudeDeltaHarness, loadFixture } from "./delta-test-harness.js";

describe("Claude result accounting", () => {
  it("counts subagent tokens once across cumulative SDK results", () => {
    const harness = createClaudeDeltaHarness();
    const main = {
      inputTokens: 11,
      outputTokens: 7,
      cacheReadInputTokens: 29,
      cacheCreationInputTokens: 6,
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
      webSearchRequests: 0,
      costUSD: 0,
    };
    const subagent = {
      ...main,
      inputTokens: 5,
      outputTokens: 3,
      cacheReadInputTokens: 9,
      cacheCreationInputTokens: 4,
    };

    function emitResult(turns: number) {
      harness.translate(loadFixture("assistant-text.json"));
      const event = harness
        .translate({
          ...loadFixture("result-success.json"),
          usage: {
            input_tokens: main.inputTokens,
            output_tokens: main.outputTokens,
            cache_read_input_tokens: main.cacheReadInputTokens,
            cache_creation_input_tokens: main.cacheCreationInputTokens,
          },
          modelUsage: {
            "claude-sonnet-4-6": {
              ...main,
              inputTokens: main.inputTokens * turns,
              outputTokens: main.outputTokens * turns,
              cacheReadInputTokens: main.cacheReadInputTokens * turns,
              cacheCreationInputTokens: main.cacheCreationInputTokens * turns,
            },
            "claude-haiku-4-5": subagent,
          },
        })
        .find((event) => event.type === "thread/tokenUsage/updated");

      return {
        last: event?.tokenUsage.last.totalTokens,
        total: event?.tokenUsage.total.totalTokens,
      };
    }

    expect([emitResult(1), emitResult(2)]).toEqual([
      { last: 74, total: 74 },
      { last: 53, total: 127 },
    ]);
  });
});
