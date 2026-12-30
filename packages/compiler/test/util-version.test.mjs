import { test } from "node:test";
import assert from "node:assert/strict";
import { compareVersions, neededToolchain } from "../src/util/version.ts";

test("versions are ordered as npm and Cargo order them", () => {
  const sorted = ["0.0.0", "0.1.0-alpha.1", "0.1.0-alpha.2", "0.1.0-main", "0.1.0-main.9.gfffffff", "0.1.0-main.10.g0000001", "0.1.0-main.10.gabcdef0", "0.1.0-main.x", "0.1.0", "0.1.1-main.1", "0.10.0"];
  for (const [i, a] of sorted.entries()) for (const [j, b] of sorted.entries()) assert.equal(Math.sign(compareVersions(a, b)), Math.sign(i - j), `${a} ${b}`);
  assert.equal(compareVersions("dev", "0.1.0"), undefined);
});

test("only >= says what a package needs", () => {
  assert.equal(neededToolchain({ lith: ">=0.1.0-main.8.g1234567" }), "0.1.0-main.8.g1234567");
  for (const engines of [undefined, null, {}, { node: ">=20" }, { lith: "0.1.0" }, { lith: 1 }]) assert.equal(neededToolchain(engines), undefined);
});
