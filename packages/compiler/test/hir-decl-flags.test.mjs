// The declaration flags have one table (hir/tree/segment.ts DECL_FLAGS). Every flag is its own single bit.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import * as segment from "../src/hir/tree/segment.ts";

describe("declaration flags: one table, distinct bits", () => {
  it("every flag is a single bit and no two flags share one", () => {
    const seen = new Map();
    for (const [key, value] of Object.entries(segment.DECL_FLAGS)) {
      assert.ok(Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0, `${key} = ${value} is not a single bit`);
      assert.ok(!seen.has(value), `${key} and ${seen.get(value)} share bit ${value}`);
      seen.set(value, key);
    }
  });

  it("each DECL_FLAG_* export is its table entry", () => {
    for (const [key, value] of Object.entries(segment.DECL_FLAGS)) assert.equal(segment[`DECL_FLAG_${key}`], value, key);
    for (const name of Object.keys(segment).filter((n) => n.startsWith("DECL_FLAG_"))) {
      assert.ok(name.slice("DECL_FLAG_".length) in segment.DECL_FLAGS, `${name} is not in DECL_FLAGS`);
    }
  });
});
