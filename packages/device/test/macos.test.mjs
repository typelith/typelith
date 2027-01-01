import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
// @requires-archives
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

const mac = process.platform === "darwin";
function build(t, mode) {
  const dir = mkdtempSync(join(import.meta.dirname, ".device-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({
    extends: resolve(import.meta.dirname, "../../tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], module: "nodenext", allowImportingTsExtensions: true, noEmit: true },
    files: [resolve(import.meta.dirname, "macos/device-main.ts")],
  }));
  const exe = join(dir, "device-probe");
  buildProgram(["--project", project, "--" + mode, "-o", exe, "--jobs", "4"]);
  return exe;
}

for (const mode of ["dev", "release"]) {
  test("device snapshots, feeds, display assertions and exit on macOS (" + mode + ")", { skip: mac ? false : "requires macOS" }, t => {
    const output = runProgram(build(t, mode), [], { timeout: 45000 });
    assert.equal(output, "snapshots agree\nfeeds closed\ndisplay assertions released\n");
  });
}

test("power and Wi-Fi changes on a Mac laptop", {
  skip: !mac ? "requires macOS" : process.env.LITH_DEVICE_CHANGES === "1" ? false :
    "NOT RUN: changing power and Wi-Fi on a Mac requires manual testing",
}, t => {
  const exe = build(t, "dev");
  console.log("Change power, go offline for a few seconds and join Wi-Fi with another gateway within three minutes.");
  const output = runProgram(exe, ["changes"], { timeout: 180000, stdio: ["ignore", "pipe", "inherit"] });
  assert.match(output, /changes observed\n$/);
});
