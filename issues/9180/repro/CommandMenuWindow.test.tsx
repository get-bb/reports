// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ExperimentalComposerCommandSuggestion } from "@get-bb/plugin-sdk/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MentionMenu } from "./MentionMenu";

afterEach(cleanup);

function skills(count: number): ExperimentalComposerCommandSuggestion[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "command",
    name: `local-skill-${index + 1}`,
    source: "skill",
    origin: "project",
    description: `Skill description ${index + 1}`,
    argumentHint: null,
    submitOnSelect: false,
  }));
}

function skillMenu(
  suggestions: readonly ExperimentalComposerCommandSuggestion[],
  selectedIndex: number,
  onApply = vi.fn(),
) {
  return (
    <MentionMenu
      state={{
        trigger: "command",
        char: "/",
        state: {
          kind: "results",
          refreshing: false,
          groups: [{ key: "skills", label: "Skills", suggestions }],
        },
      }}
      selectedIndex={selectedIndex}
      onApply={onApply}
    />
  );
}

describe("large command menus", () => {
  it("bounds mounted rows independently of the number of skills", () => {
    const { rerender } = render(skillMenu(skills(40), 0));
    const small = screen.getAllByRole("button").length;
    rerender(skillMenu(skills(277), 0));
    const large = screen.getAllByRole("button").length;

    expect(
      Math.max(small, large),
      `mounted command rows: 40 skills → ${small}; 277 skills → ${large}`,
    ).toBeLessThanOrEqual(20);
  });

  it("exposes a distant keyboard selection and applies the original command", () => {
    const suggestions = skills(277);
    const onApply = vi.fn();
    const { rerender } = render(skillMenu(suggestions, 0, onApply));

    expect(screen.queryByText("local-skill-277")).toBeNull();
    rerender(skillMenu(suggestions, 276, onApply));

    const selected = screen.getByRole("button", { name: /^local-skill-277 / });
    expect(selected.className).toContain("bg-state-active");
    fireEvent.mouseDown(selected);
    expect(onApply).toHaveBeenCalledWith(suggestions[276]);
  });
});
