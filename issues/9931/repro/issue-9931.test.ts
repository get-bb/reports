import { expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import activate from "./server";

async function probe(check: (api: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const api = await setup();
  try {
    await check(api);
  } finally {
    await api.close();
  }
}

async function setup() {
  const host = createFakePluginHost({ pluginId: "memory" });
  await activate(host.bb);
  const ctx = { projectId: "sample", threadId: "probe" };
  const run = (...args: string[]) => host.harness.runCli([...args, "--json"], ctx);
  async function ok(...args: string[]) {
    const result = await run(...args);
    expect(result.exitCode, result.stderr).toEqual(0);
    return JSON.parse(result.stdout ?? "");
  }
  async function seed(name: string) {
    const data = await ok("add", "--name", name, "--scope", "project",
      "--details", "Use the local fixture.", "--summary", name + " note",
      "--reason", "Exercise plugin commands");
    return data.memory;
  }
  return { run, ok, seed, close: () => host.harness.dispose(),
    instructions: () => host.harness.registrations.instructionProvider!(ctx) };
}

it("preserves instruction bytes on a read", () => probe(async ({ seed, ok, instructions }) => {
  for (const key of ["oak", "elm", "ash"]) await seed(key);
  const rows = async () => (await ok("catalog")).memories;
  const initial = await rows();
  expect(initial).toHaveLength(3);
  const baseline = instructions();
  const last = initial.at(-1);
  expect(baseline).toContain(last.id);
  await ok("get", last.id);
  const names = (items: { name: string }[]) => items.map(x => x.name).join(",");
  console.log("order:", names(initial), "=>", names(await rows()));
  expect(instructions()).toBe(baseline);
}));

it("uses the resolved record for deletion", () => probe(async ({ run, seed, ok }) => {
  const item = await seed("willow");
  const remove = (key: string) => run("forget", key, "--reason", "Retire fixture",
    "--expected-version", String(item.version));
  const result = await remove(item.name);
  if (result.exitCode !== 0) {
    expect((await ok("get", item.id)).memory.version).toBe(item.version);
    console.log("same version by ID, exit:", (await remove(item.id)).exitCode);
  }
  expect(result.exitCode, result.stderr).toEqual(0);
  expect((await run("get", item.id)).exitCode).toBe(1);
}));

it("accepts a matching project filter on revisions", () => probe(async ({ seed, ok }) => {
  const { id } = await seed("cedar");
  const plain = await ok("history", id);
  expect(plain.history).toHaveLength(1);
  const filtered = await ok("history", id, "--scope", "project");
  expect(filtered.history).toEqual(plain.history);
}));
