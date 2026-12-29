// The UTF-8 fast path of TextDecoder.decode copies through a managed Bytes handle.
// A raw address of a byte block must not live across an allocation that may trigger collection.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { INTRINSICS } from "../src/hir/intrinsics/registry-defs.ts";
import { dumpTreeSeg } from "../src/hir/index.ts";
import { compileSource } from "./support/front-end.mjs";

const SRC = "const d = new TextDecoder();\nexport const s = d.decode(new Uint8Array([104, 105]));\n";

describe("std does not carry raw addresses of byte blocks across allocations", () => {
  it("the primitive registry has no str.fromMemUtf8; TextDecoder copies through a handle and compiles with std", async () => {
    for (const name of ["native.byteData", "native.load.u8", "native.store.f64", "str.view"]) {
      assert.equal(INTRINSICS.some((d) => d.name === name), false, name);
    }
    assert.equal(INTRINSICS.some((d) => d.name === "str.fromMemUtf8"), false);
    const out = await compileSource(SRC, ({ stdClosure: true })); // throws on frontend failure
    const buffer = out.hirModules.get("std:src/binary/buffer.ts");
    assert.ok(buffer !== undefined, "buffer.ts is in the program");
    assert.match(dumpTreeSeg(buffer), /stringDecodeUtf8/);
  });
});
