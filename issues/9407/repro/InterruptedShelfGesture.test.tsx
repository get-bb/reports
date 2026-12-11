// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SidebarInsetSwipe } from "@/components/ui/sidebar-mobile";
import { isCompactSecondaryPanelSwipeOpening } from "@/components/ui/secondary-panel-shelf-visibility";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: 400,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  Reflect.deleteProperty(document.documentElement, "clientWidth");
});

function mountPanels() {
  const openRight = vi.fn();
  const setOpenLeft = vi.fn();
  render(
    <>
      <main data-sidebar="inset" data-testid="inset" />
      <SidebarInsetSwipe
        openMobile={false}
        setOpenMobile={setOpenLeft}
        openMobileSidebar={vi.fn()}
        setSuppressMobileOpenAnimation={vi.fn()}
        setSuppressMobileCloseAnimation={vi.fn()}
      />
      <CompactSecondaryPanelShelf
        open={false}
        onOpen={openRight}
        onClose={vi.fn()}
        srLabel="Right panel"
      />
    </>,
  );
  return { inset: screen.getByTestId("inset"), openRight, setOpenLeft };
}

function touch(
  target: HTMLElement,
  type: "touchstart" | "touchmove" | "touchend",
  identifier: number,
  x: number,
) {
  const point = { identifier, clientX: x, clientY: 120 };
  const list = (points: typeof point[]) => ({
    length: points.length,
    item: (index: number) => points[index] ?? null,
  });
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: list(type === "touchend" ? [] : [point]) },
    changedTouches: { value: list([point]) },
  });
  fireEvent(target, event);
}

function pointer(target: HTMLElement, type: string, x: number) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: 120,
    button: 0,
  });
  Object.defineProperties(event, {
    pointerType: { value: "touch" },
    pointerId: { value: 8 },
    isPrimary: { value: true },
  });
  fireEvent(target, event);
}

function swipe(target: HTMLElement, identifier: number, from: number, to: number) {
  touch(target, "touchstart", identifier, from);
  touch(target, "touchmove", identifier, to);
  touch(target, "touchend", identifier, to);
  act(() => vi.advanceTimersByTime(250));
}

it("opens the right shelf normally with a complete touch stream", () => {
  const { inset, openRight } = mountPanels();
  swipe(inset, 10, 300, 100);
  expect(openRight).toHaveBeenCalledOnce();
});

it("opens the left sidebar normally with a complete touch stream", () => {
  const { inset, setOpenLeft } = mountPanels();
  swipe(inset, 10, 35, 320);
  expect(setOpenLeft).toHaveBeenCalledWith(true);
});

it("recovers both swipe directions after a right-shelf touch loses its terminal event", () => {
  const { inset, openRight, setOpenLeft } = mountPanels();
  touch(inset, "touchstart", 9, 300);
  touch(inset, "touchmove", 9, 250);
  expect(isCompactSecondaryPanelSwipeOpening()).toBe(true);
  expect(inset.style.translate).toBe("-50px");

  // No touchend or touchcancel for contact 9. A tap and two swipes
  // have their own identifiers and all deliver their own touchend.
  swipe(inset, 10, 150, 150);
  swipe(inset, 11, 35, 320);
  swipe(inset, 12, 300, 100);

  expect({
    leftOpenRequests: setOpenLeft.mock.calls.filter(([open]) => open).length,
    rightOpenRequests: openRight.mock.calls.length,
    rightDragActive: isCompactSecondaryPanelSwipeOpening(),
  }).toEqual({ leftOpenRequests: 1, rightOpenRequests: 1, rightDragActive: false });
});

it("clears an abandoned right-shelf pointer drag before an opposite touch swipe", () => {
  const { inset, setOpenLeft } = mountPanels();
  pointer(inset, "pointerdown", 300);
  pointer(inset, "pointermove", 250);
  expect(isCompactSecondaryPanelSwipeOpening()).toBe(true);

  // Fresh touch replaces the pointer session but needs its drag cleanup too.
  swipe(inset, 10, 35, 320);

  expect({
    leftOpenRequests: setOpenLeft.mock.calls.filter(([open]) => open).length,
    rightDragActive: isCompactSecondaryPanelSwipeOpening(),
  }).toEqual({ leftOpenRequests: 1, rightDragActive: false });
});
