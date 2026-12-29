// The firmware's LapisService on a plain JVM (no device; needs a JDK: JAVAC, or javac on the PATH), over stubs of what it calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

test("a foreground service that Android destroys after its end says nothing to the next one", { skip }, t => {
  const out = mkdtempSync(join(tmpdir(), "lith-service-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const stubs = join(import.meta.dirname, "android/service");
  const built = spawnSync(javac, ["-d", out, "-sourcepath", stubs, join(stubs, "lith/lapis/ServiceMain.java"),
    resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/LapisOwner.java"),
    resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/LapisService.java")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", out, "lith.lapis.ServiceMain"], { encoding: "utf8" });
  assert.deepEqual(run.stdout.trim().split("\n"), ["first [started, app] second [started]", "an old stop [started] start 7", "destroyed by the system [started, system]"], run.stderr);
});
