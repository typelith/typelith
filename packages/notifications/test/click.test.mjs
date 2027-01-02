// Which clicks bring the window to the front (src/host/click.ts, Linux and Windows). packages/lapis/test/linux-activate.test.mjs does it on real desktops.
// @requires-archives
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { cpSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import "../../host-node/src/ts-loader.mjs";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

// The built lapis, so this is the instance `@lapisui/core/window-runtime` resolves to.
await import("../../lapis/dist/window/window-class.js");
const { bindWindowDriver, createSurfaceWindow, finishWindow, surfaceOwners } = await import("../../lapis/dist/window/owner.js");
const { clicked, hasWindow, manual, watchWindow } = await import("../src/host/click.ts");

test("window integration uses the application's copy of core", () => {
  const notifications = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json")));
  const clipboard = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../clipboard/package.json")));
  for (const manifest of [notifications, clipboard]) {
    assert.equal(manifest.peerDependencies["@lapisui/core"], "workspace:*");
    assert.equal(manifest.dependencies?.["@lapisui/core"], undefined);
    assert.equal(manifest.optionalDependencies?.["@lapisui/core"], undefined);
  }
  assert.equal(notifications.peerDependenciesMeta["@lapisui/core"].optional, true);
  assert.notEqual(clipboard.peerDependenciesMeta?.["@lapisui/core"]?.optional, true);
});

test("a program without core builds and handles clicks without a window", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "notice-"));
  const scope = join(dir.path, "node_modules/@lapisui");
  mkdirSync(scope, { recursive: true });
  symlinkSync(resolve(import.meta.dirname, "../../lapis-capability-types"), join(scope, "capability-types"), "junction");
  cpSync(resolve(import.meta.dirname, "../package.json"), join(dir.path, "package.json"));
  cpSync(resolve(import.meta.dirname, "../src/host"), join(dir.path, "src/host"), { recursive: true });
  const fromHost = createRequire(join(dir.path, "src/host/click.ts"));
  assert.throws(() => fromHost.resolve("@lapisui/core/window-runtime"), { code: "MODULE_NOT_FOUND" });
  writeFileSync(join(dir.path, "main.ts"), `
    import { clicked, hasWindow, watchWindow } from "./src/host/click.js";
    watchWindow(() => { throw new Error("no window to close"); });
    clicked(null, {});
    console.log(hasWindow());
  `);
  const project = join(dir.path, "tsconfig.json"), exe = join(dir.path, process.platform === "win32" ? "click.exe" : "click");
  writeFileSync(project, JSON.stringify({
    extends: resolve(import.meta.dirname, "../../tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"],
  }));
  buildProgram(["--project", project, "--jobs", "4", "-o", exe]);
  assert.equal(runProgram(exe).trim(), "false");
});

function open() {
  const window = createSurfaceWindow(), asked = [];
  bindWindowDriver(window, {
    close: () => finishWindow(window),
    async activate(action) { asked.push(action); },
  });
  surfaceOwners.primary = { window };
  return { lifecycle: window, asked };
}

test("a click on the notice activates the window with its token; a button, or a program that handles clicks itself, does not", () => {
  clicked(null, {}); // no window: nothing to do
  const { asked } = open();
  try {
    clicked("allow", { activationToken: "a" });
    assert.deepEqual(asked, []);
    const feed = {};
    manual.add(feed);
    clicked(null, { activationToken: "b" });
    assert.deepEqual(asked, []);
    manual.delete(feed);
    clicked(null, { activationToken: "c" });
    clicked(null, {});
    assert.deepEqual(asked, [{ activationToken: "c" }, {}]);
  } finally { delete surfaceOwners.primary; }
});

test("the clicks are watched from the first notice of a window until it closes", () => {
  let closed = 0;
  const watch = () => watchWindow(() => { closed++; });
  watch();
  assert.equal(hasWindow(), false, "a program without a window");
  try {
    const { lifecycle } = open();
    watch();
    watch();
    assert.equal(hasWindow(), true);
    lifecycle.close();
    assert.deepEqual([hasWindow(), closed], [false, 1]);
    const next = open();
    watch();
    assert.equal(hasWindow(), true);
    next.lifecycle.close();
    assert.deepEqual([hasWindow(), closed], [false, 2]);
  } finally { delete surfaceOwners.primary; }
});
