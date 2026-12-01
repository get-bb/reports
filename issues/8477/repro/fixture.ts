import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
import { getAppSettings, setAppSettings } from "@bb/db";
import { createIntegrationHarness } from "./helpers/harness.js";
import { createProjectFixture, createReadyHostThread } from "./helpers/fixtures.js";
import { sendTextMessage } from "./helpers/api.js";
import { waitForThreadStatus } from "./helpers/assertions.js";

const harness = await createIntegrationHarness({
  staticDir: resolve("apps/app/dist"),
  builtinPlugins: ["thread-list", "navigation", "composer", "drafts", "git"],
});

async function shutdown() {
  await harness.cleanup();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

try {
  setAppSettings(harness.db, {
    ...getAppSettings(harness.db),
    onboardingCompletedAt: new Date(0).toISOString(),
  });
  const project = await createProjectFixture(harness, { name: "Scroll verification" });
  const ready = await createReadyHostThread(harness, {
    projectId: project.id,
    title: "Viewport scroll fixture",
    workspace: { type: "unmanaged", path: null },
    timeoutMs: 30_000,
  });
  for (let turn = 0; turn < 12; turn += 1) {
    const text = [
      `## Verification turn ${turn + 1}`,
      ...Array.from({ length: 8 }, (_, line) =>
        `Paragraph ${line + 1}: Synthetic content for native scrolling verification. The viewport must allow earlier and later timeline rows to remain reachable.`,
      ),
    ].join("\n\n");
    await sendTextMessage(harness.api, ready.thread.id, { text });
    await waitForThreadStatus(harness.api, ready.thread.id, "idle", 30_000);
  }
  const state = { serverUrl: harness.serverUrl, threadUrl: `${harness.serverUrl}/threads/${ready.thread.id}` };
  await writeFile(process.env.REPRO_STATE_FILE ?? "/tmp/issue-8477-state.json", JSON.stringify(state));
  console.log(JSON.stringify(state));
  await new Promise<never>(() => {});
} catch (error) {
  await harness.cleanup();
  throw error;
}
