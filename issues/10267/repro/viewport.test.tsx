
describe("viewport routing probe", () => {
  it.each([
    [450, 800, 450],
    [450, 1100, 450],
    [450, 1428, 450],
    [600, 1428, 600],
    [767, 900, 767],
    [800, 900, 450],
    [800, 900, 800],
  ])("initial %i x %i, click at %i", async (start, height, end) => {
    vi.stubGlobal("innerHeight", height);
    vi.stubGlobal("innerWidth", start);
    const changes = new Set<() => void>();
    const fallback = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const base = fallback(query);
      if (query !== "(max-width: 767px)") return base;
      const events = new EventTarget();
      changes.add(() => events.dispatchEvent(new Event("change")));
      return {
        ...base,
        get matches() { return window.innerWidth <= 767; },
        addEventListener: events.addEventListener.bind(events),
        removeEventListener: events.removeEventListener.bind(events),
      };
    });
    renderLayout();
    if (start !== end) {
      act(() => {
        vi.stubGlobal("innerWidth", end);
        for (const notify of changes) notify();
        window.dispatchEvent(new Event("resize"));
      });
    }
    const trigger = screen.getByRole("button", { name: /toggle sidebar/i });
    const saved = () => window.localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY);
    const before = saved();
    fireEvent.click(trigger);
    if (end <= 767) {
      await waitFor(() => {
        const dialog = document.querySelector('[data-sidebar="panel"][role="dialog"]');
        expect(dialog?.getAttribute("data-state")).toBe("open");
        expect(trigger.getAttribute("aria-expanded")).toBe("true");
        expect(saved()).toBe(before);
      }, { timeout: 4000 });
    } else {
      expect(document.querySelector('[data-sidebar="gap"]')).toBeTruthy();
      expect(saved()).not.toBe(before);
    }
  });
});
