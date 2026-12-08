import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { hashSkillTreeFiles } from "@bb/host-daemon-contract/skill-tree";
import { makeTempDir } from "@bb/test-helpers";
import { expect, it, vi } from "vitest";
import {
  MAX_SKILL_STORE_TREES,
  ensureStoredSkillTree,
  scheduleSkillStoreGc,
  stageInjectedSkillSources,
} from "./injected-skills.js";

function fixture(name: string) {
  const bytes = Buffer.from(
    `---\nname: ${name}\ndescription: Synthetic staging fixture\n---\n\nFixture body.\n`,
  );
  const files = [
    {
      path: "SKILL.md",
      mode: 0o644,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
    },
  ];
  const treeHash = hashSkillTreeFiles(files);
  return {
    bytes,
    manifest: { files, treeHash },
    source: {
      kind: "tree",
      sourceType: "data-dir",
      name,
      description: "Synthetic staging fixture",
      treeHash,
      entryPath: "SKILL.md",
    } as const,
  };
}

function transport(fixtures: ReturnType<typeof fixture>[]) {
  const byHash = new Map(fixtures.map((f) => [f.manifest.treeHash, f]));
  function lookup(hash: string) {
    const f = byHash.get(hash);
    if (!f) throw new Error("Unknown synthetic tree");
    return f;
  }
  return {
    fetchManifest: vi.fn(async (hash: string) => lookup(hash).manifest),
    fetchContent: vi.fn(async function* (hash: string) {
      yield lookup(hash).bytes;
    }),
  };
}

it("retains every skill across concurrent staging and 129-tree cache churn", async () => {
  const dataDir = await makeTempDir();
  const skills = Array.from({ length: 129 }, (_, n) => fixture(`fixture-${n}`));
  const skillTreeTransport = transport(skills);
  const storeRoot = path.join(dataDir, "runtime", "skill-store");
  for (let round = 0; round < 3; round++) {
    const catalogs = await Promise.all(
      Array.from({ length: 3 }, (_, n) =>
        stageInjectedSkillSources({
          dataDir,
          workspacePath: null,
          skillTreeTransport,
          injectedSkillSources: skills.map(({ source }) => ({
            ...source,
            description: `Catalog ${round}-${n}`,
          })),
        }),
      ),
    );
    for (const { skillRoots } of catalogs) {
      expect(skillRoots[0]!.skills).toHaveLength(129);
      for (const { source, bytes } of skills) {
        const skillFile = path.join(
          skillRoots[0]!.path,
          source.name,
          "SKILL.md",
        );
        expect(await fs.readFile(skillFile)).toEqual(bytes);
      }
    }
    scheduleSkillStoreGc(dataDir, {
      debug: () => undefined,
      warn: () => undefined,
    });
    await vi.waitFor(
      async () => {
        const entries = await fs.readdir(storeRoot);
        expect(
          entries.filter((entry) => !entry.startsWith(".tmp-")),
        ).toHaveLength(MAX_SKILL_STORE_TREES);
      },
      { timeout: 5_000 },
    );
  }
  expect(skillTreeTransport.fetchManifest.mock.calls.length).toBeGreaterThan(
    129,
  );
  console.log(
    "129 skills, 9 concurrent-batch catalogs, all staged bytes intact after eviction and re-fetch",
  );
}, 60_000);

it("retains a zero-byte collection after the store file is restored", async () => {
  const dataDir = await makeTempDir();
  const f = fixture("memo-fixture");
  const skillTreeTransport = transport([f]);
  const retries: string[] = [];
  const logger = {
    debug: (context: object, message: string) => {
      if (
        message === "Injected skill source changed during staging; retrying" &&
        "reason" in context &&
        typeof context.reason === "string"
      ) {
        retries.push(context.reason);
      }
    },
    warn: () => undefined,
  };
  const store = await ensureStoredSkillTree({
    dataDir,
    logger,
    skillTreeTransport,
    treeHash: f.manifest.treeHash,
  });
  const storedFile = path.join(store, f.source.entryPath);
  const stage = (description: string) =>
    stageInjectedSkillSources({
      dataDir,
      workspacePath: null,
      skillTreeTransport,
      logger,
      injectedSkillSources: [{ ...f.source, description }],
    });

  expect(await fs.readFile(storedFile)).toEqual(f.bytes);
  await fs.truncate(storedFile, 0);
  const first = await stage("First catalog");
  const stagedFile = path.join(
    first.skillRoots[0]!.path,
    f.source.name,
    f.source.entryPath,
  );
  expect(await fs.readFile(stagedFile)).toHaveLength(0);

  await fs.writeFile(storedFile, f.bytes);
  expect(await fs.readFile(storedFile)).toEqual(f.bytes);
  expect((await stage("First catalog")).catalogHash).toBe(first.catalogHash);
  expect(await fs.readFile(stagedFile)).toHaveLength(0);

  const mismatch =
    "Skill file SKILL.md size mismatch: expected 0 bytes, received more than 0";
  for (const description of ["Different catalog", "Another catalog"]) {
    await expect(stage(description)).rejects.toThrow(mismatch);
  }
  expect(retries).toEqual([mismatch, mismatch, mismatch, mismatch]);
  expect(skillTreeTransport.fetchManifest).toHaveBeenCalledTimes(1);
  console.log(
    `Empty cached catalog reused; two further staging calls failed after retries: ${retries[0]}`,
  );

  vi.resetModules();
  const freshModule = await import("./injected-skills.js");
  const fresh = await freshModule.stageInjectedSkillSources({
    dataDir,
    workspacePath: null,
    skillTreeTransport,
    injectedSkillSources: [{ ...f.source, description: "First catalog" }],
  });
  expect(fresh.catalogHash).not.toBe(first.catalogHash);
  await expect(
    fs.readFile(
      path.join(fresh.skillRoots[0]!.path, f.source.name, f.source.entryPath),
    ),
  ).resolves.toEqual(f.bytes);
  console.log(
    "Fresh module on the same disk staged the correct non-empty bytes",
  );
});
