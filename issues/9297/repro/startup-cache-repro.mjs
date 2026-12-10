import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = ts.createSourceFile(
  "main.ts",
  readFileSync("apps/desktop/src/main.ts", "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const startup = source.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "runDesktopApp",
);
assert.ok(startup?.body, "cannot find the desktop startup function");
const nextStage = startup.body.statements.find(
  (node) =>
    ts.isVariableStatement(node) &&
    node.declarationList.declarations.some(
      (decl) =>
        decl.name.getText(source) === "paths" &&
        decl.initializer?.getText(source) === "createDesktopPathContext()",
    ),
);
assert.ok(nextStage, "cannot locate the end of the early startup phase");

// Compile production statements up to (but not including) path resolution.
const prefix = source.text.slice(startup.body.getStart(source) + 1, nextStage.getStart(source));
const { outputText } = ts.transpileModule(
  "(async () => {" + prefix + '\nreachedNextStage();\n})()',
  { compilerOptions: { target: ts.ScriptTarget.ESNext } },
);
const version = "0.52.0"; // held constant across fresh launch contexts

async function launch(label, isPackaged) {
  const noop = () => {};
  let reached = false;
  let calls = 0;
  const purge = Promise.withResolvers();
  const done = runInNewContext(outputText, {
    app: {
      getVersion: () => version,
      isPackaged,
      on: noop,
      requestSingleInstanceLock: () => true,
      setAppUserModelId: noop,
      setName: noop,
      whenReady: async () => {},
    },
    DESKTOP_RELEASE_CHANNEL: "stable",
    DESKTOP_RELEASE_INFO: { applicationName: "bb" },
    hostToolchain: { refresh: async () => {}, environment: () => ({}) },
    installAboutPanel: noop,
    nativeAutoUpdater: { on: noop },
    powerMonitor: { on: noop },
    process: { env: {}, platform: process.platform },
    reachedNextStage: () => { reached = true; },
    registerDesktopShutdownSignalHandlers: noop,
    session: {
      defaultSession: {
        clearCache: () => {
          calls += 1;
          return purge.promise;
        },
      },
    },
  });
  await Promise.race([done, setImmediate()]);
  console.log(label + " | version=" + version + " | clearCache=" + calls +
    " | startup continued before purge settled=" + reached);
  purge.resolve();
  await done;
  assert.ok(reached, "startup prefix did not complete");
  return calls;
}

const development = await launch("development control", false);
const first = await launch("packaged first launch", true);
const unchanged = await launch("packaged unchanged relaunch", true);
assert.equal(development, 0, "development launches do not purge the default cache");
assert.equal(first, 1, "first packaged launch reproduces the existing purge");
assert.equal(unchanged, 0, "an unchanged packaged relaunch should not purge the default cache");
