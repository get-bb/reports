// @vitest-environment jsdom

import { makeThreadQueuedMessage } from "@bb/test-helpers/domain-fixtures";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useMobileVisualViewportHeight } from "@/components/layout/useMobileVisualViewportHeight";
import { QueuedMessagesList } from "./QueuedMessagesList";

const messages = Array.from({ length: 8 }, (_, index) =>
  makeThreadQueuedMessage({ id: `q_${index}`, waitingOn: null }),
);
const noop = () => {};
const noopAsync = async () => {};

function ShellWithQueue() {
  const [shell, setShell] = useState<HTMLDivElement | null>(null);
  useMobileVisualViewportHeight(shell, true);
  return (
    <div ref={setShell} data-testid="viewport-shell">
      <QueuedMessagesList
        attachedToComposer
        queuedMessages={messages}
        sendAction="send-now"
        sendDisabled={false}
        actionDisabled={false}
        processingMessageId={null}
        processingAction={null}
        onSend={noop}
        onReorder={noop}
        onSetGroupBoundary={noop}
        onEdit={noop}
        onChangeSendTime={noopAsync}
        onDelete={noop}
        expanded
        onExpandedChange={noop}
        threadStatus="active"
      />
      <textarea aria-label="Draft" defaultValue={"one\ntwo\nthree"} />
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reduces the expanded queue request when only the visual viewport shrinks", async () => {
  const viewport = Object.assign(new EventTarget(), {
    height: 852,
    width: 393,
    scale: 1,
    offsetTop: 0,
  });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("innerHeight", 852);
  vi.stubGlobal("innerWidth", 393);
  vi.spyOn(document.body, "clientHeight", "get").mockReturnValue(852);

  render(<ShellWithQueue />);
  const drawer = screen.getByRole("region", { name: "Queued messages" });
  const requestedHeight = () => Number.parseFloat(drawer.style.height);
  const before = requestedHeight();
  expect(before).toBe(255);

  act(() => {
    screen.getByRole("textbox", { name: "Draft" }).focus();
    viewport.height = 300;
    viewport.dispatchEvent(new Event("resize"));
  });

  const shell = screen.getByTestId("viewport-shell");
  await waitFor(() => expect(shell.style.height).toBe("300px"));
  const afterVisualResize = requestedHeight();

  // Control: send a layout-viewport resize too, as desktop emulation would.
  act(() => {
    vi.stubGlobal("innerHeight", 300);
    window.dispatchEvent(new Event("resize"));
  });
  console.info(
    `Queue request (CSS px): before=${before}; visual-only=${afterVisualResize}; layout-resize=${requestedHeight()}`,
  );
  expect(afterVisualResize).toBeLessThan(before);
});
