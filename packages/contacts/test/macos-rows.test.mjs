import { test } from "node:test";
import assert from "node:assert/strict";
import { keptRows } from "../src/host/full/macos-rows.ts";

test("macOS updateContact keeps the rows whose value stays, and edits in place the ones that changed", () => {
  const same = (from) => ({ from, changed: false });
  assert.equal(keptRows(["1", "2"], ["1", "2"]), undefined);
  assert.deepEqual(keptRows(["1", "2"], ["2", "1"]), [same(1), same(0)]);
  assert.deepEqual(keptRows(["1", "2"], ["1", "3"]), [same(0), { from: 1, changed: true }]);
  assert.deepEqual(keptRows(["1", "2"], ["2"]), [same(1)]);
  assert.deepEqual(keptRows(["1"], ["1", "3"]), [same(0), { from: undefined, changed: true }]);
});
