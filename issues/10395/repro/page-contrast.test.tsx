// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import { buildBridgeInjectionScript, parsePageToShellMessage } from "@bb/mobile-bridge";
import { setPreferredTheme, usePreferredTheme } from "@/hooks/useTheme";
import { useDesktopThemeSync } from "@/hooks/useDesktopThemeSync";
import { NativeShellReporter } from "./NativeShellReporter";
import { resetNativeShellForTests } from "./native-shell";

function Page() {
  useDesktopThemeSync();
  const mode = usePreferredTheme();
  return <><NativeShellReporter /><output>{mode}</output></>;
}

it("communicates a change of page contrast to the iOS shell", async () => {
  const posted: string[] = [];
  Object.defineProperty(window, "ReactNativeWebView", {
    configurable: true,
    value: { postMessage: (raw: string) => posted.push(raw) },
  });
  new Function("window", buildBridgeInjectionScript({
    bridgeVersion: 1, appVersion: "0.0.0", platform: "ios",
    profileMode: "connect", secureContext: true,
    safeArea: { top: 59, bottom: 34, left: 0, right: 0 },
    capabilities: ["safe-area", "haptic", "badge", "open-external"],
  }))(window);
  resetNativeShellForTests();
  setPreferredTheme("light");
  const view = render(<MemoryRouter><Page /></MemoryRouter>);
  const types = () => posted.map(raw => {
    const parsed = parsePageToShellMessage(raw);
    if (!parsed.ok) throw Error(parsed.reason);
    return parsed.message.type;
  });
  expect(types()).toContain("ready");
  expect(types()).toContain("title");
  console.log("mounted:", types().join(","));
  for (const mode of ["dark", "light"] as const) {
    posted.length = 0;
    await act(async () => setPreferredTheme(mode));
    const dark = document.documentElement.classList.contains("dark");
    expect(dark).toBe(mode === "dark");
    expect(view.getByRole("status").textContent).toBe(mode);
    console.log("mode=" + mode + " .dark=" + dark + " messages=" + JSON.stringify(types()));
    // Necessary for bridge-based synchronization, not sufficient for correct icon color.
    expect.soft(types().length, "page update for " + mode).toBeGreaterThan(0);
  }
  view.unmount();
  Reflect.deleteProperty(window, "bb");
  Reflect.deleteProperty(window, "ReactNativeWebView");
  resetNativeShellForTests();
});
