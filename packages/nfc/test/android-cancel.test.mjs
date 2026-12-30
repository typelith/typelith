// The firmware's LapisNfc on a plain JVM (no device). Needs a JDK (JAVAC, or javac on the PATH).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

test("a write is called off until it begins, and a session ends only its own reading", { skip }, t => {
  const out = mkdtempSync(join(tmpdir(), "lith-nfc-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const stubs = join(import.meta.dirname, "android/java");
  const built = spawnSync(javac, ["-d", out, "-sourcepath", stubs, join(stubs, "lith/lapis/NfcMain.java"),
    resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/LapisOwner.java"),
    resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/LapisNfc.java")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", out, "lith.lapis.NfcMain"], { encoding: "utf8", timeout: 20_000 });
  assert.deepEqual(run.stdout.trim().split("\n"), [
    "connect: connect cancelled=true",
    "write: connect write cancelled=false answer=null",
    "blank: connect format answer=null",
    "overlap UNSUPPORTED_OPTION",
    "overlap write UNSUPPORTED_OPTION",
    "first tag true",
    "second reads: true",
    "over: true",
    "free: true",
    "still reads: true",
    "next tag null",
    "lost read USER_CANCELLED",
    "replacement reads: true",
    "lost write USER_CANCELLED",
    "released: true",
  ], run.stderr);
});

test("a write that has begun is answered by what comes of it, not by the cancelling", async () => {
  const state = { begun: true };
  const host = await importWithStubs(new URL("../src/host/android.ts", import.meta.url), {
    "@typelith/bindgen-android": `export const androidApplication = () => () => ({}), createAndroidBinding = () => ({});`,
    "../gen/android.jni.gen.js": `export const JNI_TABLE = "{}";`,
    "../gen/android.gen.js": `export const Context = {}, LapisContext = {}, installTransport = () => {};
      export const LapisNfc = { readingAvailable: () => true, writeNdef(app, bytes, done) { state.done = done; return 1; }, cancelWrite: () => !state.begun, closeSession() {} };`,
  }, state);
  const write = () => { const caller = new AbortController(), result = host.writeNdef([{ recordType: "empty", data: new Uint8Array(0) }], caller.signal); caller.abort(); return result; };
  const begun = write();
  state.done();
  await begun;
  state.begun = false;
  await assert.rejects(write(), { code: "USER_CANCELLED" });
});
