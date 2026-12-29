// The firmware's calls to the main thread, on a JDK alone: what is reported as not done must not happen later.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

test("a call the main thread did not begin in time is dropped", { skip }, (t) => {
  const out = mkdtempSync(join(tmpdir(), "lith-main-call-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const call = resolve(here, "../../../crates/lapis-host/android/lith/lapis/MainCall.java");
  const built = spawnSync(javac, ["-d", out, call, join(here, "android/java/MainCallMain.java")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", out, "lith.lapis.MainCallMain"], { encoding: "utf8" });
  assert.equal(run.stdout, "prompt true 1\nlate false 1\ninterrupted false 1 true\nslow true 2\nfailed no window\n", run.stderr);
});
