// The firmware's LapisDocument on a plain JVM (no device): what a save leaves in the document when the provider fails half-way. The classes
// of android.jar have no bodies, so test/android/java has the few it calls. Needs a JDK (JAVAC, or javac on the PATH).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const stubs = join(here, "android/java");
const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

let classes;
test.before(() => {
  if (skip) return;
  classes = mkdtempSync(join(tmpdir(), "lith-document-"));
  const document = resolve(here, "../../../crates/lapis-host/android/lith/lapis/LapisDocument.java");
  const firmware = resolve(document, "../LapisSaves.java");
  const built = spawnSync(javac, ["-d", classes, "-sourcepath", stubs, join(stubs, "DocumentMain.java"), document, firmware], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
});
test.after(() => { if (classes) rmSync(classes, { recursive: true, force: true }); });
const java = (...args) => spawnSync(javac.replace(/javac$/, "java"), [`-Djava.io.tmpdir=${classes}`, "-cp", classes, "DocumentMain", ...args], { encoding: "utf8" });

test("a save that fails leaves the old content in the document, or in a file the error names (LH-29)", { skip }, () => {
  const run = java("good", "full", "dead", "offline", "write-only");
  assert.deepEqual(run.stdout.trimEnd().split("\n"), [
    "good null [something new] cache 0",
    "full INTERNAL [the old text] cache 0",
    "dead INTERNAL [the o] cache 0 kept [the old text] and told",
    "offline INTERNAL [the old text] cache 0",
    "write-only PERMISSION_DENIED [the old text] cache 0",
  ], run.stderr);
});

test("a new document that its provider refuses to open is written when the provider says it is empty", { skip }, () => {
  const run = java("new", "new-write-only", "new-unsized");
  assert.deepEqual(run.stdout.trimEnd().split("\n"), ["new null [something new] cache 0", "new-write-only null [something new] cache 0", "new-unsized INTERNAL [] cache 0"], run.stderr);
});

test("after a process that died in a save, the next one drops the copy of a whole document and keeps and tells of that of a damaged one", { skip }, () => {
  for (const [place, left] of [
    ["open", "[the old text] [something new]"],
    ["write", "[somet] [something new] kept [the old text] and told"],
    ["close", "[something new] [something new]"],
  ]) {
    const dir = join(classes, place);
    assert.equal(java("kill", place, dir).status, 9);
    const next = java("next", dir);
    assert.equal(next.stdout.trimEnd(), left, next.stderr);
  }
});

test("a document released while its provider keeps the reader waiting lets go at once and closes what comes late", { skip }, () => {
  const run = java("cancel", "open", "read", "wait");
  assert.deepEqual(run.stdout.trimEnd().split("\n"), ["open", "read", "wait"].map(where => `${where} INTERNAL at once true closed true`), run.stderr);
});

test("stat and out-of-order reads share one descriptor and release it, including pipes", { skip }, () => {
  const run = java("ranges");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trimEnd().split(/\r?\n/), ["6 1700000000123", "efbc", "6", "-1 -1", "-1 -1"]);
});
