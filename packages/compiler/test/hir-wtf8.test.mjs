// WTF-8 encoding of program strings (hir/wire/wtf8.ts): lone surrogates never become U+FFFD through the TIR / HIR string tables, strings embedded in type tables
// or hashes; a real-checker part checks end to end from string literals to the HIR string table.

import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

import { decodeWtf8, encodeWtf8 } from "../src/hir/wire/wtf8.ts";
import { FrozenStringTable, WorkStringTable } from "../src/hir/tree/segment.ts";
import { HK_LIT_STR } from "../src/hir/schema.ts";
import { TypeTable } from "../src/hir/types/types.ts";
import { Sha256, sha256Utf8 } from "../src/hir/shared/hash.ts";
import { compileSource } from "./support/front-end.mjs";

const SAMPLES = ["", "abc", "﻿bom", "é中😀", "a\ud800b", "x\udc00y", "\udbff", "😀", "\ude00\ud83d", "a\ud800\ud800"];
const units = (s) => [...s].map((c) => c.charCodeAt(0));

describe("hir/wtf8: encoding and decoding", () => {
  it("well-formed strings are byte-identical to UTF-8", () => {
    for (const s of SAMPLES.filter((x) => x.isWellFormed())) assert.deepEqual(encodeWtf8(s), new TextEncoder().encode(s), s);
  });
  it("a lone surrogate takes 3 bytes (ED A0..BF xx), a surrogate pair combines into 4 bytes", () => {
    assert.deepEqual([...encodeWtf8("a\ud800b")], [0x61, 0xed, 0xa0, 0x80, 0x62]);
    assert.deepEqual([...encodeWtf8("\udc00")], [0xed, 0xb0, 0x80]);
    assert.deepEqual([...encodeWtf8("😀")], [0xf0, 0x9f, 0x98, 0x80]);
  });
  it("lossless round trip (including BOM and lone surrogates)", () => {
    for (const s of SAMPLES) {
      const b = encodeWtf8(s);
      assert.deepEqual(units(decodeWtf8(b)), units(s), JSON.stringify(s));
      assert.equal(decodeWtf8(b, 0, b.byteLength), s);
    }
  });
  it("CESU-8 high / low surrogates joined by the checker decode back to the same JS string", () => {
    assert.equal(decodeWtf8(new Uint8Array([0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80])), "😀");
  });
  it("the hash does not collide a lone surrogate with U+FFFD", () => {
    assert.notEqual(sha256Utf8("a\ud800"), sha256Utf8("a�"));
    const digest = sha256Utf8("é中");
    assert.equal(digest, createHash("sha256").update("é中").digest("hex"));
    assert.equal(sha256Utf8("é中"), digest);
  });
});

describe("hir/wtf8: string table and type table", () => {
  it("WorkStringTable → wire format → FrozenStringTable keeps lone surrogates", () => {
    const w = new WorkStringTable();
    const ids = SAMPLES.map((s) => w.intern(s));
    const { offsets, bytes } = w.encodeWire();
    const f = new FrozenStringTable(offsets, bytes);
    SAMPLES.forEach((s, i) => assert.deepEqual(units(f.get(ids[i])), units(s)));
  });
  it("after copying two byte spellings of one string from a read-only table into a writable one, later numbers are unchanged", () => {
    const parts = [[], [0xf0, 0x9f, 0x98, 0x80], [0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80], [0x78]];
    const offsets = new Uint32Array(parts.length + 1);
    parts.forEach((p, i) => { offsets[i + 1] = offsets[i] + p.length; });
    const w = WorkStringTable.fromReadonly(new FrozenStringTable(offsets, new Uint8Array(parts.flat())));
    assert.deepEqual(Array.from({ length: w.count }, (_, i) => w.get(i)), ["", "😀", "😀", "x"]);
    assert.deepEqual(["😀", "x", "", "new"].map((s) => w.intern(s)), [1, 3, 0, 4]);
  });
  it("strings embedded in the type table (string literal types) keep lone surrogates", () => {
    const t = new TypeTable();
    const lone = t.internLitString("a\ud800");
    const repl = t.internLitString("a�");
    assert.notEqual(lone, repl);
    const r = TypeTable.fromWords(t.toWords());
    assert.equal(r.getType(lone)?.lit.value, "a\ud800");
    assert.equal(r.getType(repl)?.lit.value, "a�");
  });
});

describe("hir/wtf8: real checker end to end", () => {
  it("a surrogate pair built by enum initializers beside the same character written directly does not shift later strings", async () => {
    const out = await compileSource('enum E { A = "\\ud83d" + "\\ude00" }\nconst x: string = "😀";\nconsole.log(E.A, x, "tail1", "tail2");');
    const main = [...out.hirModules].find(([key]) => key === "demo:main.ts")[1];
    const lits = [];
    for (let i = 1; i < main.nodeCount; i++) if (main.kindOf(i) === HK_LIT_STR) lits.push(main.strings.get(main.slotA(i)));
    assert.deepEqual(lits.sort(), ["tail1", "tail2", "😀", "😀"]);
  });
  it("lone surrogates in string literals and templates reach the HIR string table unchanged", async () => {
    const out = await compileSource('const s = "a\\ud800b"; const t = `x\\udc00y`; console.log(s + t);');
    const found = new Set();
    for (const seg of out.hirModules.values()) {
      for (let i = 0; i < seg.strings.count; i++) found.add(seg.strings.get(i));
    }
    assert.ok(found.has("a\ud800b"), "missing a\\ud800b");
    assert.ok(found.has("x\udc00y"), "missing x\\udc00y");
    for (const s of found) assert.ok(!s.includes("�"), `U+FFFD in an HIR string: ${JSON.stringify(s)}`);
  });
});

it("the cache key tells lone surrogates apart", () => {
  const key = (text) => new Sha256().updateFramedUtf8(text).digestHex();
  assert.notEqual(key("\ud800"), key("\ud801"));
});
