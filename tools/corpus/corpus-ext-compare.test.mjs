import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compareOutputs } from "./corpus-ext-compare.mjs";
import { deviationFindings, wptCases } from "./reference.mjs";
import * as shims from "./shims.mjs";

const { cases, findings } = wptCases(shims);
assert.deepEqual(findings, []);
const probe = name => ({ ...cases.find(c => c.name === name), external: true });

test("ordinary WPT probes require every live Node byte even when Lith matches the fixture", () => {
  const c = probe("sse-ws/events");
  const stdout = readFileSync(c.expectedFile);
  assert.ok(stdout.length);
  assert.ok(compareOutputs(c, stdout, stdout).pass);
  for (let i = 0; i < stdout.length; i++) {
    const node = Buffer.from(stdout);
    node[i] ^= 1;
    assert.equal(compareOutputs(c, stdout, node).pass, false);
  }
  assert.equal(compareOutputs(c, stdout, stdout.subarray(0, -1)).pass, false);
});

test("S07 pins both transcripts and changes only the final counter", () => {
  const c = probe("sse-ws/loopback");
  const node = readFileSync(c.file.replace(/\.ts$/, ".expected"));
  const lith = readFileSync(c.expectedFile);
  assert.equal(node.subarray(-3).toString(), "\n0\n");
  assert.deepEqual(lith, Buffer.concat([node.subarray(0, -2), Buffer.from("5\n")]));
  assert.ok(compareOutputs(c, lith, node).pass);
  assert.equal(compareOutputs(c, node, node).pass, false);
  assert.equal(compareOutputs(c, lith, lith).pass, false);
  assert.equal(compareOutputs({ ...c, directives: { deviation: "no decision" } }, lith, node).pass, false);
  assert.ok(deviationFindings({ ...c, row: {} }).length);
  assert.ok(deviationFindings({ ...c, directives: {} }).length);
});
