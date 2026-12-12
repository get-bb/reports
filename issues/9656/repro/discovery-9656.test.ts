import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { pipeline } from "../../../../tests/integration/native-roots-golden/pipeline.js";
import { deleteHostSkill } from "../../../host-daemon/src/command-handlers/list-skills.js";
import { withTestHarness } from "../helpers/test-app.js";
import * as discovery from "../../src/services/providers/native-roots.js";
import * as execution from "../../src/services/system/execution-options.js";
import * as rpc from "../../src/services/hosts/online-rpc.js";
import {
  deleteProjectSkill,
  listProjectSkills,
} from "../../src/services/skills/skill-listing.js";

it("preserves provider membership and keeps installed skills read-only", async () => {
  const homeDir = await mkdtemp(join(process.cwd(), ".skill-home-"));
  const save = async (name: string, data: string) => {
    const file = join(homeDir, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  };
  const skill = (root: string, name: string) =>
    save(
      root + "/" + name + "/SKILL.md",
      "---\nname: " + name + "\ndescription: fixture\n---\nDemo\n",
    );
  try {
    const cache = ".codex/plugins/cache/sample/";
    await save(
      ".codex/config.toml",
      '[plugins."active@sample"]\nenabled = true\n[plugins."portable@sample"]\nenabled = true\n',
    );
    for (const id of ["active", "portable", "unused"]) {
      const base = cache + id + "/1.0.0/";
      const format = id === "portable" ? ".claude-plugin" : ".codex-plugin";
      await save(base + format + "/plugin.json", JSON.stringify({ name: id }));
      await skill(base + "skills", "probe");
    }
    const addon = ".gemini/config/plugins/garden";
    await save(
      addon + "/plugin.json",
      JSON.stringify({ name: "garden", skills: ["./skills/tools/leaf"] }),
    );
    await skill(addon + "/skills", "stem");
    await skill(addon + "/skills/tools", "leaf");
    await skill(addon + "/skills/tools", "hidden");
    for (const folder of [".gemini", ".claude", ".codex"])
      await skill(folder + "/skills", "carbon");
    const readers = ["acp-antigravity", "claude-code", "codex"];
    const providers = await Promise.all(
      readers.map(async (providerId) => ({
        providerId,
        skills: (await pipeline({ providerId, homeDir, cwd: null })).skills,
      })),
    );
    for (const { providerId, skills } of providers) {
      console.log(providerId, JSON.stringify(skills.map((s) => s.name).sort()));
      expect(skills.some((s) => s.name === "carbon")).toBe(true);
    }
    await withTestHarness(async ({ deps }) => {
      vi.spyOn(execution, "listSystemProviderInfosForHost").mockResolvedValue(
        [],
      );
      vi.spyOn(discovery, "listNativeRootSkills").mockResolvedValue({
        providers,
        sharedSkills: [],
        workspaceSkills: [],
      });
      const workspace = { cwd: null, hostId: "fixture" };
      const entries = await listProjectSkills(deps, { workspace });
      const names = entries.map((s) => s.name);
      expect(names).toContain("active:probe");
      expect(names).not.toContain("hidden");
      expect.soft(names).toContain("portable:probe");
      expect.soft(names).not.toContain("unused:probe");
      expect.soft(names).toContain("leaf");
      const copies = entries.filter((s) => s.name === "carbon");
      expect(copies).toHaveLength(1);
      const stem = entries.find((s) => s.name === "stem");
      if (!stem) throw Error("missing direct skill");
      for (const { name, scope, manageable, providers } of [stem, ...copies]) {
        console.log(JSON.stringify({ name, scope, manageable, providers }));
      }
      expect
        .soft(copies[0])
        .toMatchObject({ providers: readers, manageable: false });
      expect.soft(stem).toMatchObject({ scope: "plugin", manageable: false });
      const root = join(homeDir, addon, "skills");
      vi.spyOn(rpc, "callHostOnlineRpcForWork").mockImplementation(
        async (_, { command }) => {
          if (
            command.type !== "host.delete_skill" ||
            command.rootPath !== root ||
            command.name !== "stem"
          )
            throw Error("unexpected target");
          return deleteHostSkill(command, { dataDir: homeDir });
        },
      );
      try {
        await deleteProjectSkill(deps, { skillId: stem.id, workspace });
      } catch (error) {
        expect(error).toMatchObject({ code: "forbidden" });
      }
      const intact = existsSync(join(root, "stem", "SKILL.md"));
      console.log("plugin file intact:", intact);
      expect(intact).toBe(true);
    });
  } finally {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  }
});
