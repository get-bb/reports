import { hostToolchain } from "@bb/process-utils";
import { afterEach, expect, it, vi } from "vitest";
import { defaultInstallTarball } from "./protocol-self-update.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each(["discovered CLI", "npm on PATH"] as const)(
  "isolates daemon settings from the installer environment (%s)",
  async (mode) => {
    vi.stubEnv("BB_SLOPCOP_TEST_MARKER", "fixture");
    vi.stubEnv("NODE_ENV", "fixture");
    vi.stubEnv("SLOPCOP_ORDINARY_SETTING", "retained");
    vi.stubEnv("BB_APP_NPM_PREFIX", undefined);
    vi.spyOn(hostToolchain, "npmCli").mockReturnValue(
      mode === "discovered CLI"
        ? { node: process.execPath, cli: "fixture-npm-cli.js" }
        : null,
    );

    const observeLaunch = vi.fn(
      async (
        _file: string,
        _args: string[],
        { env }: { env: NodeJS.ProcessEnv },
      ) => ({
        daemonSettingPresent: env.BB_SLOPCOP_TEST_MARKER !== undefined,
        nodeModePresent: env.NODE_ENV !== undefined,
        ordinarySettingPreserved: env.SLOPCOP_ORDINARY_SETTING === "retained",
      }),
    );
    await defaultInstallTarball("fixture.tgz", async (file, args, options) => {
      await observeLaunch(file, args, options);
    });

    expect(observeLaunch).toHaveBeenCalledOnce();
    await expect(observeLaunch.mock.results[0].value).resolves.toEqual({
      daemonSettingPresent: false,
      nodeModePresent: false,
      ordinarySettingPreserved: true,
    });
  },
);
