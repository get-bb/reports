
it("10124 compares provider launches with the same local profile", async () => {
  const command = join(workspaceDir, "agy");
  const home = join(workspaceDir, "home");
  mkdirSync(home);
  writeFileSync(join(home, "profile-present"), "yes");
  // Model the external CLI's reported store split; no actual accounts or secrets.
  writeFileSync(command, `#!${process.execPath}
const fs = require("node:fs");
const fileMode = Boolean(process.env.SSH_TTY) ||
  process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === "1";
const visible = fileMode && fs.existsSync(process.env.HOME + "/profile-present");
if (process.argv[2] === "usage") {
  if (!visible) { console.error("Please sign in"); process.exit(1); }
  const groups = [{ name: "Sample", buckets: [{ name: "Daily", remaining_fraction: 0.75 }] }];
  console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } }));
} else {
  process.env.FAKE_ACP_MODEL_CONFIG = "1";
  if (!visible) {
    process.env.FAKE_ACP_AUTH_METHODS = "agent.login";
    process.env.FAKE_ACP_TERMINAL_AUTH_ARGS = "login";
  }
  import(${JSON.stringify(FAKE_AGENT_PATH)});
}
`, { mode: 0o755 });

  async function observe(tty: string, fileMode: string) {
    const launch = {
      dialectId: "antigravity",
      agent: { command, args: ["acp"] },
      envVars: { HOME: home },
    };
    vi.stubEnv("SSH_TTY", tty || undefined);
    vi.stubEnv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", fileMode || undefined);
    const quota = await waitForResponse(sendRequest("provider/usage", {
      providerId: "acp-antigravity", envVars: {},
      providerOptions: launchProviderOptions(launch),
    }));
    // selectedModel skips the short-lived discovery cache between launches.
    const catalog = await waitForResponse(sendModelList({
      ...launch, selectedModel: "fake/default", cwd: workspaceDir,
    }));
    const thread = await waitForResponse(sendRequest("thread/start", {
      threadId: "case-" + requestId(), cwd: workspaceDir, instructionMode: "append",
      options: executionOptions({ providerOptions: launchProviderOptions(launch) }),
    }));
    const summary = {
      usage: (quota.result as {usage: {status: string}}).usage.status,
      models: catalog.error?.data?.recovery?.kind ??
        (modelListResultSchema.parse(catalog.result).models.some(m => m.model === "fake/default") ? "listed" : "absent"),
      thread: thread.error?.data?.recovery?.kind ??
        (thread.result ? "started" : "absent"),
    };
    return summary;
  }

  try {
    const service = await observe("", "");
    const terminal = await observe("test-tty", "");
    const explicit = await observe("", "1");
    console.error(JSON.stringify({service, terminal, explicit}));
    expect(terminal).toEqual({usage: "ok", models: "listed", thread: "started"});
    expect(explicit).toEqual(terminal);
    expect(service).toEqual(terminal);
  } finally {
    vi.unstubAllEnvs();
  }
});
