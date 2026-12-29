// The firmware's LapisInput on a plain JVM (no device): the user changes the keyboard while the old one has a batch open. The classes of
// android.jar have no bodies, so input-connection/ has those it names, and InputMain is the kernel. Needs a JDK (JAVAC, or javac on the PATH).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const stubs = join(here, "input-connection");
const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

test("a keyboard that is taken away in a batch leaves its word, and the next one starts with no batch", { skip }, (t) => {
  const out = mkdtempSync(join(tmpdir(), "lith-input-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const source = readFileSync(resolve(here, "../../../crates/lapis-host/android/lith/lapis/LapisInput.java"), "utf8");
  const java = source.replace(/native boolean native(Editor|Compose|Finish|Batch)\((.*)\);/g, (_, name, args) =>
    `boolean native${name}(${args}) { return InputMain.${name.toLowerCase()}(${args.split(", ").map(a => a.split(" ")[1])}); }`);
  writeFileSync(join(out, "LapisInput.java"), java);
  const built = spawnSync(javac, ["-d", out, "-sourcepath", stubs, join(stubs, "lith/lapis/InputMain.java"), join(out, "LapisInput.java")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", out, "lith.lapis.InputMain"], { encoding: "utf8" });
  assert.deepEqual(run.stdout.trim().split("\n"), [
    "batches 1", "compose hel",
    "- the old one closes", "finish", "batches 0",
    "- the new one", "batches 1", "compose p",
    "- the old one, late",
    "- the new one", "batches 0",
  ], run.stderr);
});
