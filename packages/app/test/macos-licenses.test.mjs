// @requires-archives
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { build, mac, privateHome, run } from "./macos/harness.mjs";

test("the native license asset contains the linked packages", mac, () => {
  const dir = mkdtempSync(join(tmpdir(), "notices-"));
  try {
    const exe = build(dir, resolve(import.meta.dirname, "macos/licenses.ts"));
    assert.deepEqual(run(exe, privateHome(dir)), ["licenses true true"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
