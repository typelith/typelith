// The firmware's LapisRecords on a plain JVM (no device): alarms, presses and region crossings kept on a disk that fails.
// Needs a JDK (JAVAC, or javac on the PATH), and not to be root: a directory that cannot be written stands for a full disk.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status !== 0 ? "NOT RUN: no JDK (JAVAC, or javac on the PATH)" : process.getuid?.() === 0 ? "NOT RUN: root may write everywhere" : false;

test("what could not be read, written or deleted is thrown, and the file stays as it was", { skip }, t => {
  const out = mkdtempSync(join(tmpdir(), "lith-records-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const built = spawnSync(javac, ["-d", out, join(import.meta.dirname, "android/java/lith/lapis/RecordsMain.java"),
    resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/LapisRecords.java")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), [`-Djava.io.tmpdir=${out}`, "-cp", out, "lith.lapis.RecordsMain"], { encoding: "utf8" });
  assert.deepEqual(run.stdout.trim().split("\n"), [
    "none []", "empty body true", "empty end 2", "no lines 0",
    "full disk: append thrown, remove thrown, delete thrown", "kept 2",
    "unreadable: read thrown, append thrown", "kept 2",
    "no rename: write thrown, left over false",
    "after all [2 two, 3 three]", "twice ok",
  ], run.stderr);
});
