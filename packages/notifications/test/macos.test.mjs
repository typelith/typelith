// @requires-archives
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

const skip = process.platform === "darwin" ? false : "requires macOS";

function build(dir, main) {
  const project = join(dir, "tsconfig.json"), exe = join(dir, "program");
  writeFileSync(project, JSON.stringify({
    extends: resolve(import.meta.dirname, "../../tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith"] },
    files: [main],
  }));
  buildProgram(["--project", project, "--jobs", "4", "-o", exe]);
  return exe;
}

test("unbundled refusals, immediate and scheduled requests, and exit after releasing callbacks", { skip }, () => {
  using dir = mkdtempDisposableSync(join(import.meta.dirname, ".objects-"));
  const exe = build(dir.path, resolve(import.meta.dirname, "macos/objects.ts"));
  assert.equal(runProgram(exe, [], { timeout: 15000 }), "refusals checked\nrequests checked\n");
});

test("the manual alarm program builds", { skip }, () => {
  using dir = mkdtempDisposableSync(join(import.meta.dirname, ".manual-"));
  build(dir.path, resolve(import.meta.dirname, "macos/manual.ts"));
});

test("replace and cancel alarms and receive the button press in macos/manual.ts", {
  skip: skip || "NOT RUN: macOS notification delivery needs a person to grant permission and press a button",
});
