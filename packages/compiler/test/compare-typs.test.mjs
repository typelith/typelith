import assert from "node:assert/strict";
import test from "node:test";
import { hasTypsCoverage, rawTypes } from "../../../tools/corpus/typs.mjs";
import { LTRE_MAGIC_U32, LTRE_MAJOR, LTRE_MINOR, SEC_STRINGS, SEC_TYPES, STAGE_TIR } from "../src/hir/ids.ts";
import { encodeSectionWire, wordSection } from "../src/hir/wire/section-wire.ts";

test("compare-typs reads the original external-string section without serializing the type pool", () => {
  const words = Int32Array.of(0x53505954, 0, 1, 1, 5);
  const backing = encodeSectionWire(LTRE_MAGIC_U32, LTRE_MAJOR, LTRE_MINOR, [STAGE_TIR, 0, 0, 0, 2],
    [wordSection(SEC_STRINGS, Int32Array.of(0, 0), 1), wordSection(SEC_TYPES, words)], true);
  const { bytes } = rawTypes({ backing: () => backing });
  assert.equal(bytes.buffer, backing.buffer);
  assert.deepEqual([...bytes], [...new Uint8Array(words.buffer)]);
});

test("compare-typs rejects empty, forward-only and collapsed full runs", () => {
  assert.equal(hasTypsCoverage(0, 0, true), false);
  assert.equal(hasTypsCoverage(10000, 0, false), false);
  assert.equal(hasTypsCoverage(1, 1, false), false);
  assert.equal(hasTypsCoverage(1, 1, true), true);
  assert.equal(hasTypsCoverage(10000, 1, false), true);
});
