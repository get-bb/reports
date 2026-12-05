import {
  createThreadSection,
  listActiveVisiblePinnedThreadRoots,
} from "@bb/db";
import { threadSchema } from "@bb/domain";
import { sidebarBootstrapResponseSchema } from "@bb/server-contract";
import { expect, it } from "vitest";
import { readJson } from "../helpers/json.js";
import {
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("includes a side-chat child in the sidebar and pins after organization", async () => {
  await withTestHarness(async (harness) => {
    const { environment, project, thread: root } = seedThreadFixture(harness);
    const sideChat = seedThread(harness.deps, {
      environmentId: environment.id,
      projectId: project.id,
      sourceThreadId: root.id,
      lifecycleOwnerThreadId: root.id,
      originKind: "fork",
      originPluginId: "side-chat",
      visibility: "hidden",
    });
    seedThreadRuntimeState(harness.deps, {
      environmentId: environment.id,
      providerThreadId: "repro-side-chat-session",
      threadId: sideChat.id,
    });
    const requestThread = async (
      path: string,
      status: number,
      method = "GET",
      body?: Record<string, unknown>,
    ) => {
      const response = await harness.app.request(`/api/v1/threads${path}`, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      });
      const data = await readJson(response);
      expect(response.status, JSON.stringify(data)).toBe(status);
      return threadSchema.parse(data);
    };
    const spawn = (visibility?: "visible") =>
      requestThread("", 201, "POST", {
        origin: "cli",
        projectId: project.id,
        providerId: "codex",
        model: "gpt-5",
        input: [{ type: "text", text: "Check the example project" }],
        environment: { type: "reuse", environmentId: environment.id },
        senderThreadId: sideChat.id,
        parentThreadId: sideChat.id,
        ...(visibility === undefined ? {} : { visibility }),
      });
    const projectThreadIds = async () => {
      const response = await harness.app.request("/api/v1/sidebar-bootstrap");
      expect(response.status).toBe(200);
      const data = sidebarBootstrapResponseSchema.parse(await readJson(response));
      const entry = data.projects.find((candidate) => candidate.id === project.id);
      expect(entry).toBeDefined();
      return entry?.threads.map(({ id }) => id) ?? [];
    };
    const pinnedIds = () =>
      listActiveVisiblePinnedThreadRoots(harness.db).map(({ id }) => id);

    const child = await spawn();
    const control = await spawn("visible");
    expect(child.parentThreadId).toBe(sideChat.id);
    expect((await requestThread(`/${child.id}`, 200)).id).toBe(child.id);
    const initial = await projectThreadIds();
    expect(initial).toContain(root.id);
    expect(initial).toContain(control.id);
    expect(initial).not.toContain(sideChat.id);

    const pinned = await requestThread(`/${child.id}/pin`, 200, "POST");
    expect(pinned.pinnedAt).toEqual(expect.any(Number));
    await requestThread(`/${control.id}/pin`, 200, "POST");
    const pins = pinnedIds();
    expect(pins).toContain(control.id);

    await requestThread(`/${child.id}/unpin`, 200, "POST");
    const { section } = createThreadSection(harness.db, harness.hub, {
      name: "Example work",
    });
    const detached = await requestThread(`/${child.id}`, 200, "PATCH", {
      parentThreadId: null,
      sectionId: section.id,
    });
    expect(detached).toMatchObject({ parentThreadId: null, sectionId: section.id });
    const afterDetach = await projectThreadIds();

    console.info(
      JSON.stringify({
        defaultVisibility: child.visibility,
        explicitVisibility: control.visibility,
        visibilityAfterDetach: detached.visibility,
        inSidebar: initial.includes(child.id),
        inPins: pins.includes(child.id),
        inSidebarAfterDetach: afterDetach.includes(child.id),
      }),
    );
    expect.soft(initial.includes(child.id), "sidebar after spawn").toBe(true);
    expect.soft(pins.includes(child.id), "visible pin roots after pin").toBe(true);
    expect.soft(afterDetach.includes(child.id), "sidebar after detach").toBe(true);
  });
});
