// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("pauses in a mounted inert panel, then resumes", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync("src/styles/activity-motion.css", "utf8");
  document.head.append(style);
  // jsdom parses @layer but does not cascade it. Apply just its rules in order.
  const layer = style.sheet!.cssRules[0] as CSSLayerBlockRule;
  style.textContent = Array.from(layer.cssRules, rule => rule.cssText).join("\n");
  const panel = document.createElement("section");
  document.body.append(panel);
  for (const kind of ["spin", "pulse", "sweep"]) {
    const el = document.createElement("span");
    el.className = "bb-motion-" + kind;
    panel.append(el);
    const state = () => getComputedStyle(el).animationPlayState;
    expect(getComputedStyle(el).animation).toContain(el.className);
    el.toggleAttribute("data-motion-offscreen", true);
    expect(state()).toBe("paused");
    el.toggleAttribute("data-motion-offscreen", false);
    const visible = state();
    panel.toggleAttribute("inert", true);
    const closed = state();
    panel.toggleAttribute("inert", false);
    const reopened = state();
    console.log(kind, visible, closed, reopened);
    expect.soft([visible, closed, reopened], kind).toEqual(["running", "paused", "running"]);
    el.remove();
  }
});
