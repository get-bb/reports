import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { strict as assert } from "node:assert";

const read = file => readFileSync(resolve(process.argv[2] ?? ".", file), "utf8");
const actions = read("apps/cli/src/commands/thread/actions.ts");
const source = actions.match(/^function resolveThreadMessageMode\([\s\S]*?^}/m)?.[0];
assert.ok(source, "mode resolver not found");
// Import just this pure helper from the trusted checkout. No CLI or server startup.
const js = stripTypeScriptTypes("export " + source);
const { resolveThreadMessageMode: mode } = await import(
  "data:text/javascript," + encodeURIComponent(js)
);
const person = mode(undefined, undefined);
const agent = mode(undefined, "thr_sender");
const explicit = mode("steer", "thr_sender");
console.log("person:", person, "| agent:", agent, "| explicit:", explicit);
assert.deepEqual([person, agent, explicit], ["steer", "steer-if-supported", "steer"]);
const help = actions.split("\n").find(line => line.includes("Message mode:"));
assert.ok(help?.includes(person + " (default from a person)"));
assert.ok(help?.includes(agent + " (default from an agent thread:"));
const guide = read("plugins/bb-guide/skills/bb-cli/SKILL.md");
const advice = guide.split(/^- /m).find(item => item.startsWith("\x60bb thread tell\x60"));
assert.ok(advice, "coordination guidance not found");
console.log("guide:", advice.trim().replace(/\s+/g, " "));
const missing = [person, agent, "--mode steer"].filter(token =>
  !advice.includes("\x60" + token + "\x60")
);
if (missing.length) {
  console.error("FAIL: missing from guidance:", missing.join(", "));
  process.exitCode = 1;
} else {
  console.log("PASS: both mode names and the explicit override are present");
}
