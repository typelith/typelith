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

/** What `main` prints, run with these classes of the firmware. */
function printed(t, main, firmware) {
  const out = mkdtempSync(join(tmpdir(), "lith-records-")), java = join(import.meta.dirname, "android/java");
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const built = spawnSync(javac, ["-d", out, "-sourcepath", java, join(java, `lith/lapis/${main}.java`),
    ...firmware.map(name => resolve(import.meta.dirname, `../../../crates/lapis-host/android/lith/lapis/${name}.java`))], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), [`-Djava.io.tmpdir=${out}`, "-cp", out, `lith.lapis.${main}`], { encoding: "utf8" });
  assert.equal(run.stderr, "");
  return run.stdout.trim().split("\n");
}

test("what could not be read, written or deleted is thrown, and the file stays as it was", { skip }, t => {
  assert.deepEqual(printed(t, "RecordsMain", ["LapisRecords"]), [
    "none []", "empty body true", "empty end 2", "no lines 0",
    "full disk: append thrown, remove thrown, delete thrown", "kept 2",
    "unreadable: read thrown, append thrown", "kept 2",
    "no rename: write thrown, left over false",
    "after all [2 two, 3 three]", "twice ok",
  ]);
});

test("deliveries that an earlier version kept are read and acked, and a new one is written as they are", { skip }, t => {
  assert.deepEqual(printed(t, "DeliveriesMain", ["LapisDeliveries", "LapisRecords"]), [
    String.raw`old [d1|n3|approve|\0, d2|n3|reply|a\tb\nc\\]`, String.raw`acked [d2|n3|reply|a\tb\nc\\]`,
    "second x", String.raw`new ID|n|\0|a\tb\nc\\`, "kept 2",
    "log a delivery could not be kept", "second still", "log a delivery could not be kept",
  ]);
});
