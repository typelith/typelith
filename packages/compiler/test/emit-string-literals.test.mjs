import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkoutRtBindings } from "./support/rt-table.mjs";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { FuncEmitter } from "../src/emit/functions/m5-function.ts";
import { HF_SHARED_ASCII, TYPE_ID_MASK } from "../src/emit/ir/m5-abi.gen.ts";

import { staticStringDef, UnitBuilder } from "../src/emit/ir/m5-unit.ts";

test("static string headers use the runtime's literal hashes", () => {
  const runtimeTests = readFileSync(new URL(
    "../../../crates/lith-runtime/src/object/string_reference.rs", import.meta.url,
  ), "utf8");
  const vectors = /fn literal_hash_vectors\(\) \{\s+let vectors: \[.*; (\d+)\] = \[([\s\S]*?)\];/.exec(runtimeTests);
  assert.ok(vectors, "Rust literal_hash_vectors table");
  const rows = [...vectors[2].matchAll(/\(&\[([^\]]*)\], (0x[\da-f]+|\d+)\),/g)];
  assert.equal(rows.length, Number(vectors[1]));

  for (const [, units, expected] of rows) {
    const [unit, repeat] = units.split("; ");
    const value = repeat === undefined
      ? String.fromCharCode(...(units ? units.split(", ").map(Number) : []))
      : String.fromCharCode(Number(unit)).repeat(Number(repeat));
    const emitted = staticStringDef("@literal", value, "private");
    const header = /\] \} \{ i32 \d+, i32 \d+, i32 (\d+), i32 (\d+),/.exec(emitted);
    assert.ok(header, `string header for ${units}`);
    assert.equal(Number(header[1]), value.length, units);
    assert.equal(Number(header[2]), Number(expected), units);
  }
});

test("release shares equal identifier literals across units without pooling patch strings", () => {
  const a = new UnitBuilder("a", undefined, { numbering: {} });
  const b = new UnitBuilder("b", undefined, { numbering: {} });
  assert.equal(a.strConst("field_1"), b.strConst("field_1"));
  assert.notEqual(a.strConst("field_1"), a.strConst("Field_1"));
  assert.notEqual(a.strConst("字"), b.strConst("字"));
  assert.notEqual(a.strConst("a".repeat(65)), b.strConst("a".repeat(65)));
  assert.match(a.finish("").llText, /linkonce_odr hidden constant/);
  const patch = new UnitBuilder("patch", undefined, { remote: true });
  assert.notEqual(patch.strConst("field_1"), a.strConst("field_1"));
  assert.match(patch.finish("").llText, /private unnamed_addr constant/);
});

test("shortJoin excludes shared ASCII before copying inline bytes", () => {
  const cg = new CodeGen(new UnitBuilder("join", checkoutRtBindings()));
  const fe = Object.assign(Object.create(FuncEmitter.prototype), { cg, val: v => "%s" + v });
  fe.shortJoin([1, 2, 3]);
  const masks = cg.lines.filter(line => line.includes(" = and i32 "));
  assert.equal(masks.length, 3);
  for (const line of masks) assert.ok(line.endsWith(", " + (TYPE_ID_MASK | HF_SHARED_ASCII)), line);
});
