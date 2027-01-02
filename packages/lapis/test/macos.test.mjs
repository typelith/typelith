import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

// @requires-archives
const skip = process.platform !== "darwin" && "requires macOS";

test("macOS offscreen window refusals, close request and process exit", { skip }, t => {
  const dir = mkdtempSync(join(tmpdir(), "window-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = join(dir, "headless");
  buildProgram(["--dev", "--project", join(import.meta.dirname, "macos/tsconfig.headless.json"), "-o", program, "--jobs", "4"]);
  const out = runProgram(program, [], { env: { ...process.env, LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" } });
  assert.equal(out.trim(), "window closed");
});

test("macOS background window customTitleBar, titleBarArea, resize and zoom setState", { skip }, t => {
  const dir = mkdtempSync(join(tmpdir(), "window-bg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = join(dir, "window-bg");
  buildProgram(["--dev", "--project", join(import.meta.dirname, "macos/tsconfig.window.json"), "-o", program, "--jobs", "4"]);
  const out = runProgram(program, [], { env: { ...process.env, LITH_UI_WINDOW: "background", LITH_UI_RENDERER: "reference" } });
  assert.equal(out.trim(), "background window ok");
});

test("the macOS activation example builds without launching it", { skip }, t => {
  assert.equal(existsSync(join(import.meta.dirname, "macos/Info.plist")), true);
  const dir = mkdtempSync(join(tmpdir(), "window-manual-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  buildProgram(["--dev", "--project", join(import.meta.dirname, "macos/tsconfig.json"), "-o", join(dir, "activate"), "--jobs", "4"]);
});

test("macos/activate-main.ts restores a minimized window after a notification action", {
  skip: skip || "NOT RUN: observing macOS window activation requires a person",
});
