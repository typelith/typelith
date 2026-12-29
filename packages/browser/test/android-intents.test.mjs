// The firmware's LapisIntents on a plain JVM (no device): the redirect that ends a sign-in is not also a link to open, and the text of
// another application is read whatever kind of CharSequence it is. Needs a JDK (JAVAC, or javac on the PATH).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

test("a sign-in session alone gets its redirect; other links go to the router", { skip }, t => {
  const out = mkdtempSync(join(tmpdir(), "lith-intents-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const stubs = join(import.meta.dirname, "android/java");
  const built = spawnSync(javac, ["-d", out, "-sourcepath", stubs, join(stubs, "lith/lapis/IntentsMain.java"),
    resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/LapisOwner.java"),
    resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/LapisIntents.java")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", out, "lith.lapis.IntentsMain"], { encoding: "utf8" });
  assert.deepEqual(run.stdout.trim().split("\n"), [
    "sign-in MyApp://Callback/done?code=1&state=2",
    "router MyApp://callback/done?code=1&state=2",
    "activation MyApp://callback/done?code=1&state=2",
    "router myapp://callback/doneNot",
    "activation myapp://callback/doneNot",
    "router myapp://elsewhere/done",
    "activation myapp://elsewhere/done",
    "duplicate 0",
    "web https://example.com/?state=one",
    "same path 0",
    "normalized https://example.com/callback?state=s",
    "normalized https://example.com/./x/%2E./callback#reply",
    "kept for a later router 3",
    "router myapp://Callback/done?again",
    "activation myapp://Callback/done?again",
    "fixed lithauth://callback?code=1&state=s",
    "router lithauth://other?code=1",
    "activation lithauth://other?code=1",
    "worker true",
    "free true",
    "no return",
    "next late://callback?code=1&state=n",
    "next late://callback?code=2&state=w",
    "text spanned null",
  ], run.stderr);
});
