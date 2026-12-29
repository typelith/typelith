// Run under lake env. Reject only proof failures in the named theorem.
// Each mutant starts again from the same warning-free control.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync("LithFormal/Boundary.lean", "utf8");
const mutations = [
  ["statusOut", '1 => if kind == "Status"', '1 => if kind != "Status"'],
  ["sharedModes", 'escape := "nocapture"', 'escape := "invalid"'],
  ["recordOutOnly", 'p.kind != "RecordOutPtr"', 'p.kind == "RecordOutPtr"'],
  ["sharedOwnership", 'block "consume_linear"', 'block "borrow"'],
  ["rootedWords", '.string | .bytes => "consume_linear"', '.string => "consume_linear"'],
  ["payloadSafe", "alignUp (stop + opt.toNat)", "alignUp stop"],
];

function run(name, text) {
  const file = join(process.argv[2], name + ".lean");
  writeFileSync(file, text);
  return spawnSync("lean", ["--json", file], { encoding: "utf8" });
}
const control = run("control", source);
assert.equal(control.status, 0, control.stdout + control.stderr);
for (const [name, before, after] of mutations) {
  assert.equal(source.split(before).length, 2, name + " mutation anchor");
  const start = source.indexOf("theorem " + name + " ");
  assert.ok(start >= 0, name);
  const first = source.slice(0, start).split("\n").length;
  const last = first + source.slice(start).split("\n\n")[0].split("\n").length - 1;
  const result = run(name, source.replace(before, after));
  assert.equal(result.status, 1, name + " " + result.stderr);
  const errors = result.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(d => d.severity === "error");
  assert.ok(errors.some(d => first <= d.pos.line && d.pos.line <= last &&
    /unsolved goals|omega could not prove the goal|proved that the proposition|Tactic .* failed|type mismatch|not definitionally equal|grind.*failed/i.test(d.data)),
    name + ": " + result.stdout);
  console.log("canary " + name + " DEAD (Lean rc=1)");
}
