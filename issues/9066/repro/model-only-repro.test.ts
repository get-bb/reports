import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  experimental_assembleCapturedThreadEvents as assembleCapturedThreadEvents,
  experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import { handleLine } from "../bridge.js";

it("completes a real Claude model-only skill selection without an assistant reply", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "bb-claude-skill-"));
  const cwd = join(scratch, "workspace");
  const config = join(scratch, "claude");
  const name = "internal-checklist";
  const skill = join(cwd, ".claude", "skills", name);
  const bridge = createBridgeJsonRpcTestHarness(handleLine);
  const threadId = "thread-model-only";
  const options = {
    permissionMode: "accept-edits",
    permissionScope: "workspace",
    approvalReviewer: "user",
    permissionEscalation: "ask",
    instructions: "Answer briefly.",
    providerOptions: { workflowsEnabled: false },
  };
  let providerThreadId = threadId;
  try {
    await mkdir(config);
    await mkdir(skill, { recursive: true });
    await writeFile(
      join(skill, "SKILL.md"),
      "---\nname: internal-checklist\ndescription: Reviews an example for clarity.\nuser-invocable: false\n---\nIdentify one point of confusion.\n",
    );
    vi.stubEnv("CLAUDE_CONFIG_DIR", config);
    vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    vi.stubEnv("ANTHROPIC_BASE_URL", process.env.REPRO_DENY_ENDPOINT ?? "http://127.0.0.1:1");
    vi.stubEnv("ANTHROPIC_API_KEY", "local-fixture-not-a-credential");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", undefined);
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("CLAUDECODE", undefined);
    bridge.sendRequest(1, "thread/start", {
      threadId, cwd, instructionMode: "append", options,
    });
    const started = await bridge.waitForResponse(1);
    expect(started).toHaveProperty("result.providerThreadId", expect.any(String));
    if (started.result && typeof started.result === "object" && "providerThreadId" in started.result) {
      providerThreadId = String(started.result.providerThreadId);
    }
    const prefix = "Please review ";
    const suffix = ", then answer in one word.";
    bridge.sendRequest(2, "turn/start", {
      threadId, providerThreadId, clientRequestId: "creq_abcdefghjk", options,
      input: [{
        type: "text",
        text: prefix + "/" + name + suffix,
        mentions: [{
          start: prefix.length,
          end: prefix.length + 1 + name.length,
          resource: { kind: "command", trigger: "/", name, source: "skill", origin: "project", label: name, argumentHint: null },
        }],
      }],
    });
    expect(await bridge.waitForResponse(2)).toHaveProperty("result");
    const events = () => assembleCapturedThreadEvents(bridge.messages, "claude-code");
    await vi.waitFor(() => {
      expect(events()).toContainEqual(expect.objectContaining({ type: "turn/completed", status: "completed" }));
    }, { timeout: 12_000 });
    const projects = join(config, "projects");
    const transcript = await vi.waitFor(async () => {
      const transcripts = (await readdir(projects, { recursive: true }))
        .filter((file) => file.endsWith(".jsonl"));
      const content = (await Promise.all(transcripts.map((file) => readFile(join(projects, file), "utf8")))).join("\n");
      expect(content).toContain("This skill can only be invoked by Claude");
      return content;
    });
    const rows = transcript.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const queued = rows.find((row) => row.type === "queue-operation" && row.operation === "enqueue");
    expect(queued?.content).toBe("/internal-checklist Please review internal-checklist, then answer in one word.");
    const userRows = rows.filter((row) => row.type === "user");
    expect(userRows.some((row) => row.message.content === "/internal-checklist")).toBe(true);
    expect(JSON.stringify(userRows)).not.toContain(suffix);
    expect(events()).toContainEqual(expect.objectContaining({
      type: "item/completed",
      item: expect.objectContaining({
        type: "agentMessage",
        text: expect.stringContaining("This skill can only be invoked by Claude"),
      }),
    }));
    console.log("Live bridge: completed; bb agentMessage contains the local refusal; surrounding text appears only in the enqueue diagnostic, not as a conversational user message.");
  } finally {
    bridge.sendRequest(3, "thread/stop", { threadId, providerThreadId, intent: "interrupt", activeTurnId: null });
    await bridge.waitForResponse(3).catch(() => undefined);
    bridge.restore();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
}, 20_000);
