
describe("optional Claude plugin MCP servers", () => {
  it("does not report first-time sign-in as expired in either fresh thread", async () => {
    const options = {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    };
    const servers = Array.from({ length: 6 }, (_, index) => ({
      name: `plugin:sample:addon-${index + 1}`,
      status: "needs-auth",
    }));
    const notices: unknown[][] = [];

    harness.sendRequest(10, "initialize", {
      protocolVersion: 1,
      client: { name: "test", version: "1.0.0" },
    });
    await harness.waitForResponse(10);

    for (const index of [1, 2]) {
      const threadId = `${THREAD_ID}_${index}`;
      const requestId = index * 10;
      const noticeOffset = mcpSignInWarnings().length;
      activeQuery = createControlledQuery();
      activeQuery.mcpServerStatus.mockResolvedValue(servers);

      harness.sendRequest(requestId + 1, "thread/start", {
        threadId,
        cwd: workspaceDir,
        instructionMode: "append",
        options,
      });
      const started = await harness.waitForResponse(requestId + 1);
      const { providerThreadId } = z
        .object({ providerThreadId: z.string() })
        .parse(started.result);

      try {
        harness.sendRequest(requestId + 2, "turn/start", {
          threadId,
          providerThreadId,
          clientRequestId: `creq_23456789a${index + 1}`,
          input: [{ type: "text", text: "hi" }],
          options,
        });
        await harness.waitForResponse(requestId + 2);

        // No prior connected status on either thread. Leave one connector
        // pending at init so the post-turn MCP status read also runs.
        activeQuery.emit({
          type: "system",
          subtype: "init",
          session_id: providerThreadId,
          mcp_servers: servers.map((server, serverIndex) =>
            serverIndex === 5 ? { ...server, status: "pending" } : server,
          ),
        } as unknown as SDKMessage);
        emitSuccessResult(
          providerThreadId,
          `00000000-0000-4000-8000-00000000000${index}`,
        );
        await vi.waitFor(() => {
          expect(activeQuery.mcpServerStatus).toHaveBeenCalledTimes(1);
        });

        notices.push(
          mcpSignInWarnings()
            .slice(noticeOffset)
            .map((warning) => warning.summary),
        );
      } finally {
        harness.sendRequest(requestId + 3, "thread/stop", {
          threadId,
          providerThreadId,
          intent: "release",
          activeTurnId: null,
        });
        await harness.waitForResponse(requestId + 3);
      }
    }

    expect(notices).toEqual([[], []]);
  }, 20_000);
});
