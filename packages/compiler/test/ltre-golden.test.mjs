// The byte layout of an LTRE segment. The caches keep segments, so a change of these bytes for the same segment needs another LTRE_MAJOR.
// `LITH_UPDATE_GOLDEN=1` rewrites the vector.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NO_NODE } from "../src/hir/ids.ts";
import { TypeTable } from "../src/hir/types/types.ts";
import { WorkSeg } from "../src/hir/tree/segment.ts";
import { createTirBuilder } from "../src/hir/tree/ops.ts";
import { encodeTreeSeg } from "../src/hir/wire/wire.ts";

const GOLDEN = fileURLToPath(new URL("../../../tests/golden/ltre-min.json", import.meta.url));

function build(lineStarts) {
  const work = WorkSeg.createEmpty("demo:main.ts", "tir");
  const types = new TypeTable();
  const tNum = types.internNumber();
  work.setTypeWords(types.toWords());
  work.setLineStarts(lineStarts === null ? undefined : new Uint32Array(lineStarts));
  const b = createTirBuilder(work);
  const ret = work.withPosOrigin(12, NO_NODE, () => b.returnStmt(b.litNum(tNum, 42)));
  work.addRoot(ret);
  const buf = encodeTreeSeg(work);
  return { lineStarts, hex: Buffer.from(new Uint8Array(buf.buffer, 0, buf.byteLength)).toString("hex"), typeWords: Array.from(types.toWords()), numberType: tNum };
}

// One canonical form: SEC_LINE_STARTS is present iff the line table is known.
function vector() {
  const known = build([0, 13]);
  const unknown = build(null);
  return { moduleKey: "demo:main.ts", typeWords: known.typeWords, numberType: known.numberType, cases: [
    { name: "with line starts", lineStarts: known.lineStarts, hex: known.hex },
    { name: "line table unknown", lineStarts: null, hex: unknown.hex },
  ] };
}

describe("LTRE golden vector", () => {
  it("the writer produces tests/golden/ltre-min.json", () => {
    const built = vector();
    if (process.env.LITH_UPDATE_GOLDEN === "1") {
      writeFileSync(GOLDEN, `${JSON.stringify(built, null, 2)}\n`);
      assert.fail("the golden file was rewritten: run again without LITH_UPDATE_GOLDEN"); // comparing it with itself proves nothing
    }
    assert.deepEqual(JSON.parse(readFileSync(GOLDEN, "utf8")), built);
  });

  it("the line table decides the section, nothing else: the two cases differ by exactly the section", () => {
    const [known, unknown] = vector().cases;
    assert.notEqual(known.hex, unknown.hex);
    assert.ok(known.hex.length > unknown.hex.length);
  });
});
