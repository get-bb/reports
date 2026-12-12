// @vitest-environment jsdom
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  OpenInTargetRequest,
  WorkspaceOpenTarget,
} from "@bb/host-daemon-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { startLocalApiServer } from "../../../../host-daemon/src/local-api";
import { resolveHostDaemonLocalApiConfig } from "../../../../host-daemon/src/local-api-config";
import { FilePreview } from "@/components/secondary-panel/FilePreview";
import { appToast } from "@/components/ui/app-toast";
import { openInTarget } from "@/lib/api-host-daemon";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { buildOpenFileExternallyHandler } from "@/views/thread-detail/threadWorkspaceOpenPath";
import { AppFileExternalNavigationHost } from "./AppFileExternalNavigationHost";

vi.mock("@/hooks/queries/environment-queries", () => ({
  useEnvironment: () => ({
    data: {
      hostId: "host_fixture_remote",
      path: "/workspace",
      status: "ready",
      hostLifecycle: "active",
    },
    isLoading: false,
  }),
}));
vi.mock("@/hooks/queries/thread-panel-queries", () => ({
  useThreadStorageLocation: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    hasDaemon: true,
    isLocalDaemonHost: (id: string) => id === "host_fixture_local",
  }),
}));

const discovery = vi.hoisted(() => ({
  open: vi.fn<(request: OpenInTargetRequest) => Promise<void>>(),
  targets: [
    {
      id: "vscode",
      kind: "editor",
      label: "VS Code",
      capabilities: {
        openDirectory: true,
        openFile: true,
        openFileAtLine: true,
      },
      remoteSshCapabilities: {
        openDirectory: true,
        openFile: true,
        openFileAtLine: true,
      },
    },
  ] satisfies WorkspaceOpenTarget[],
}));
vi.mock("@/hooks/useWorkspaceOpenTargets", () => ({
  useWorkspaceOpenTargets: () => ({
    isLoading: false,
    openWorkspace: discovery.open,
    workspaceOpenTargets: discovery.targets,
    fetchWorkspaceOpenTargetsForPath: null,
  }),
}));

function ReadyPreview() {
  const { openFileExternally } = useAppNavigationHost();
  return (
    <FilePreview
      path="fixture.md"
      state={{
        kind: "ready",
        file: { name: "fixture.md", contents: "# Preview fixture" },
        lineRange: null,
        textPreviewKind: "markdown",
      }}
      onOpenInEditor={buildOpenFileExternallyHandler({
        root: { kind: "workspace", environmentId: "env_fixture" },
        canOpenFileExternally: true,
        openFileExternally,
        lineNumber: null,
      })}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  discovery.open.mockReset();
});

it("does not emit an external-open error for an already rendered preview when the remote host is unmapped", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "bb-open-repro-"));
  const launch = vi.fn(async () => {});
  const daemon = await startLocalApiServer({
    dataDir,
    hostId: "host_fixture_local",
    localApiConfig: resolveHostDaemonLocalApiConfig({ hostDaemonPort: 0 }),
    serverUrl: window.location.origin,
    serverPort: Number(window.location.port) || 80,
    getConnected: () => true,
    openInTarget: launch,
  });
  try {
    discovery.open.mockImplementation((request) =>
      openInTarget(daemon.port, request),
    );
    const showError = vi
      .spyOn(appToast, "error")
      .mockReturnValue("repro-toast");
    render(
      <AppFileExternalNavigationHost>
        <ReadyPreview />
      </AppFileExternalNavigationHost>,
    );
    await screen.findByRole("heading", { name: "Preview fixture" });
    fireEvent.click(screen.getByRole("button", { name: /^Open in editor/ }));
    await waitFor(() => expect(discovery.open).toHaveBeenCalledOnce());
    expect(discovery.open).toHaveBeenCalledWith(
      expect.objectContaining({
        context: {
          kind: "remote-ssh",
          hostId: "host_fixture_remote",
          serverOrigin: window.location.origin,
        },
        path: "/workspace/fixture.md",
        targetId: "vscode",
      }),
    );
    const sent = discovery.open.mock.results[0];
    if (sent.type !== "return")
      throw new Error("Expected a returned daemon request");
    await sent.value.catch(() => undefined);
    expect(launch).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { name: "Preview fixture" }),
    ).toBeTruthy();
    expect(showError).not.toHaveBeenCalled();
  } finally {
    cleanup();
    await daemon.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
