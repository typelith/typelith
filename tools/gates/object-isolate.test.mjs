import { test } from "node:test";
import assert from "node:assert/strict";
import { objectIsolateReport } from "./object-isolate.mjs";

test("isolate entry modules cannot hide current() behind super", () => {
  const files = new Map(["reflection", "output"].map(name =>
    [`crates/lith-runtime/src/isolate/${name}.rs`, "let iso = super::current();"]));
  assert.equal(objectIsolateReport(files, {}).over.length, 2);
});
