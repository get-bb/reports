// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { installFakeFlowLayout, setFakeHeight } from "@/test/fake-flow-layout";
import { ScrollPositionKeeper } from "./scroll-position-keeper";

let dispose: (() => void) | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  dispose?.();
  vi.useRealTimers();
  document.body.replaceChildren();
});

function scenario() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const scroller = document.createElement("div");
  const content = document.createElement("div");
  scroller.append(content);
  document.body.append(scroller);

  function row(id: string, height: number) {
    const el = document.createElement("div");
    el.setAttribute("data-timeline-row-id", id);
    setFakeHeight(el, height);
    return el;
  }
  const rows = Array.from({ length: 8 }, (_, i) => row(String(i), 120));
  content.append(...rows);
  const layout = installFakeFlowLayout({ scrollElement: scroller, viewportHeight: 360 });
  const keeper = new ScrollPositionKeeper({
    bottomThresholdPx: 4,
    deferWritesWhileScrolling: true,
    getContentElement: () => content,
    getFloorElement: () => null,
    getFooterElement: () => null,
    getScrollElement: () => scroller,
    getTopLevelRows: () => content.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
    initiallyAttached: false,
  });
  const disconnect = keeper.connect(scroller);
  dispose = () => { disconnect(); layout.restore(); };
  layout.userScrollTo(120);
  vi.advanceTimersByTime(500);
  scroller.dispatchEvent(new TouchEvent("touchstart"));
  layout.layoutScrollTo(0);
  const anchor = rows[0]!;
  return {
    scroller, content, layout, anchor, keeper,
    prepend() {
      content.prepend(row("older-a", 150), row("older-b", 150));
      keeper.reconcile();
    },
  };
}

it("exposes prepended rows in native scroll space without moving the anchor during a touch", () => {
  const { anchor, scroller, prepend } = scenario();
  const top = anchor.getBoundingClientRect().top;
  expect(scroller.scrollTop).toBe(0);

  prepend();

  expect(anchor.getBoundingClientRect().top).toBe(top);
  expect(scroller.scrollTop, "scroll room above the anchored row while touch is active").toBe(300);
});

it("does not count a deferred correction's late landing as touch momentum", () => {
  const { anchor, content, scroller, layout, keeper, prepend } = scenario();
  const top = anchor.getBoundingClientRect().top;
  const setScrollTop = vi.spyOn(scroller, "scrollTop", "set").mockImplementation(() => {});
  prepend();
  scroller.dispatchEvent(new TouchEvent("touchend"));
  vi.advanceTimersByTime(160);
  expect(setScrollTop.mock.calls[0]).toEqual([300]);
  expect(scroller.scrollTop).toBe(0);
  scroller.dispatchEvent(new Event("scroll"));

  // Deliver the correction later without generating any new touch or wheel input.
  setScrollTop.mockRestore();
  layout.layoutScrollTo(300);
  keeper.reconcile();
  expect(scroller.scrollTop).toBe(300);
  expect(content.style.transform, "a landed correction must not produce a second correction").toBe("");
  expect(anchor.getBoundingClientRect().top).toBe(top);
});
