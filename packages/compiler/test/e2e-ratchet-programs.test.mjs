// The programs of the instruction ratchet (tools/bench/ratchet) build in release and print what Node prints. The ratchet step
// (tools/bench.mjs --ratchet) builds them too, but only where perf is. One release build has them all, each a module of its own
// with its top-level code as it stands; a program that breaks it is then built alone and named.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { caseModules } from "./support/case-binary.mjs";
import { locateTools } from "./support/native-tools.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const DIR = join(LITH, "tools/bench/ratchet");
const files = readdirSync(DIR).filter(f => f.endsWith(".ts")).sort();
const { missing } = locateTools(LITH);
const programs = caseModules(Object.fromEntries(files.map(f => [basename(f, ".ts"), readFileSync(join(DIR, f), "utf8")])), { args: ["--release"] });

for (const file of files) {
  test(`${file} in release prints what Node prints`, { skip: missing.length > 0 && `NOT RUN: ${missing.join("; ")}` }, () => {
    const node = spawnSync(process.execPath, ["--no-warnings", join(DIR, file)], { encoding: "utf8" });
    assert.equal(node.status, 0, node.stderr);
    assert.equal(programs.output(basename(file, ".ts")), node.stdout);
  });
}
