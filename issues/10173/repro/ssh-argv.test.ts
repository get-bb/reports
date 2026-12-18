import { expect, it } from "vitest";
import { openPathInTargetWithRuntime } from "../src/index.js";

it("passes the SSH path to the Linux editor verbatim", async () => {
  const launches: string[][] = [];
  for (const path of ["/work/client.web", "/work/client.web/"]) {
    await openPathInTargetWithRuntime(
      {
        context: { kind: "remote-ssh", sshAuthority: "lab" },
        columnNumber: null,
        lineNumber: null,
        path,
        targetId: "vscode",
      },
      {
        applicationDirectories: [],
        desktopFileDirectories: [],
        platform: "linux",
        hasExecutable: async (command) => command === "code",
        execFile: async (file, args) => {
          launches.push([file, ...args]);
          return { stdout: "" };
        },
      },
    );
  }
  expect(launches).toEqual([
    ["code", "--remote", "ssh-remote+lab", "/work/client.web"],
    ["code", "--remote", "ssh-remote+lab", "/work/client.web/"],
  ]);
});
