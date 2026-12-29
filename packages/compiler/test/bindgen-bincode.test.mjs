// The Bincode-LE cursor's own rules (the byte identity with Rust bincode over 10,000 random nested cases is
// crates/lith-bindgen-conformance, `cargo test`): fixed-width little-endian layouts, u64 counts, the attachment side table,
// and what a reader refuses — a count whose minimum wire size exceeds the input, nesting deeper than 64, bad tags,
// invalid UTF-8, truncated input and trailing bytes. The shared golden vectors Rust bincode writes
// (tests/bindgen/bincode-vectors.jsonl, crates/lith-bindgen-conformance/tests/vectors.rs; the Swift half is
// tests/bindgen/apple/vectors/main.swift) are checked against the combinators and against a `.gen.ts` emit-ts.ts writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as B from "../src/bindgen/bincode-le.ts";
import { reachable } from "../src/bindgen/closure.ts";
import { emitTs } from "../src/bindgen/emit-ts.ts";
import { asTs, writeRuntime } from "../../../tests/bindgen/probes.mjs";
import { parseIr } from "../src/bindgen/ir.ts";
import { checkCase, codec } from "../../../crates/lith-bindgen-conformance/bincode-le.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const VECTORS = readFileSync(join(LITH, "tests/bindgen/bincode-vectors.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const bytes = (text) => Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16));
function encode(f) {
  const w = new B.Writer();
  f(w);
  return w;
}

test("layouts are bincode 1.x fixint little-endian", () => {
  const w = encode((w) => {
    B.writeBool(w, true);
    B.writeU16(w, 0x1234);
    B.writeI32(w, -2);
    B.writeU64(w, 0xfedcba9876543210n);
    B.writeF64(w, 1.5);
    B.writeStr(w, "é");
    B.writeOpt(w, undefined, B.writeU8);
    B.writeOpt(w, 7, B.writeU8);
    B.writeArr(w, [1, 2], B.writeU8);
    B.writeMap(w, new Map([["k", -1n]]), B.writeStr, B.writeI64);
    B.writeTag(w, 3);
  });
  assert.equal(hex(w.finish()), "01" + "3412" + "feffffff" + "1032547698badcfe" + "000000000000f83f" + "0200000000000000c3a9" +
    "00" + "0107" + "02000000000000000102" + "0100000000000000" + "01000000000000006b" + "ffffffffffffffff" + "03000000");
});

test("a growing writer keeps every byte (the buffer is replaced while writing)", () => {
  const w = encode((w) => B.writeArr(w, Array.from({ length: 300 }, (_, i) => BigInt(i)), B.writeU64));
  const r = new B.Reader(w.finish());
  assert.deepEqual(B.readArr(r, 8, B.readU64), Array.from({ length: 300 }, (_, i) => BigInt(i)));
  r.end();
});

test("large bytes travel beside the stream as attachment indices", () => {
  const big = new Uint8Array(1 << 16).fill(9);
  const w = encode((w) => { B.writeAttach(w, big); B.writeAttach(w, big.subarray(1)); });
  assert.equal(hex(w.finish()), "0000000001000000");
  assert.equal(w.attachments.length, 2);
  const r = new B.Reader(w.finish(), w.attachments);
  assert.equal(B.readAttach(r), big);
  assert.equal(B.readAttach(r).length, (1 << 16) - 1);
  assert.throws(() => B.readAttach(new B.Reader(bytes("05000000"))), /no attachment 5/);
});

test("readers refuse corrupt input before allocating", () => {
  // a count of 2^40 u32 elements in 8 bytes of input
  assert.throws(() => B.readArr(new B.Reader(bytes("0000000000010000")), 4, B.readU32), /count 1099511627776 exceeds the input/);
  assert.throws(() => B.readMap(new B.Reader(bytes("0300000000000000" + "0102")), 2, B.readU8, B.readU8), /exceeds the input/);
  assert.throws(() => B.readBytes(new B.Reader(bytes("0500000000000000aabb"))), /exceeds the input/);
  assert.throws(() => B.readArr(new B.Reader(bytes("0100000000000000")), 0, B.readU8), /zero-size/);
  assert.throws(() => B.readBool(new B.Reader(bytes("02"))), /invalid bool tag 2/);
  assert.throws(() => B.readOpt(new B.Reader(bytes("07")), B.readU8), /invalid option tag 7/);
  assert.throws(() => B.readStr(new B.Reader(bytes("0100000000000000ff"))), TypeError);
  assert.throws(() => B.readU32(new B.Reader(bytes("0102"))), /unexpected end of input/);
  const r = new B.Reader(bytes("0100"));
  B.readU8(r);
  assert.throws(() => r.end(), /trailing bytes/);
});

test("a writer refuses what the wire would silently change", () => {
  for (const [write, value] of [[B.writeU8, 256], [B.writeI8, -129], [B.writeU16, -1], [B.writeI32, 2 ** 31], [B.writeU32, 1.5],
    [B.writeU64, -1n], [B.writeI64, 1n << 63n]])
    assert.throws(() => encode((w) => write(w, value)), RangeError, `${write.name}(${value})`);
  // a tag no case of the enum has
  const ir = parseIr({ version: 1, module: "e", platform: "loopback", decls: [
    { kind: "enum", name: "E", cases: [{ name: "a" }] },
    { kind: "class", name: "C", methods: [{ name: "set", static: true, params: [{ name: "e", type: { ref: "E" } }] }] }] });
  assert.match(emitTs(reachable(ir, ["C"]), ["C"]), /throw new RangeError\("bincode: invalid E kind"\)/);
});

test("an unpaired surrogate crosses the wire as it is (WTF-8), and nothing else that is not UTF-8 does", () => {
  for (const text of ["a\ud800b", "\udfff", "é😀\udc00\ud800"]) {
    const w = encode((w) => B.writeStr(w, text));
    assert.equal(B.readStr(new B.Reader(w.finish())), text);
  }
  assert.equal(hex(encode((w) => B.writeStr(w, "\ud800")).finish()), "0300000000000000eda080");
  assert.throws(() => B.readStr(new B.Reader(bytes("0100000000000000ff"))), TypeError);
});

test("nesting is bounded at 64 on both sides", () => {
  const nested = (depth) => (depth === 0 ? 1 : [nested(depth - 1)]);
  const writeNested = (depth) => (w, v) => (depth === 0 ? B.writeU8(w, v) : B.writeArr(w, v, writeNested(depth - 1)));
  const readNested = (depth) => (r) => (depth === 0 ? B.readU8(r) : B.readArr(r, 1, readNested(depth - 1)));
  const ok = encode((w) => writeNested(64)(w, nested(64)));
  assert.deepEqual(readNested(64)(new B.Reader(ok.finish())), nested(64));
  assert.throws(() => encode((w) => writeNested(65)(w, nested(65))), /nesting deeper than 64/);
  const deep = bytes("0100000000000000".repeat(65) + "01");
  assert.throws(() => readNested(65)(new B.Reader(deep)), /nesting deeper than 64/);
});

test("shared vectors: the combinators write Rust bincode's bytes and read them back", () => {
  assert.ok(VECTORS.length >= 250, `${VECTORS.length} vectors`);
  VECTORS.forEach((c, i) => assert.equal(checkCase(JSON.stringify(c), i), c.b, `vector ${i} ${JSON.stringify(c.s)}`));
});

/** The vectors' schemas as declaration IR (a tuple is a struct `T<n>` of fields f0…, an enum `E<n>` of cases V0…). */
function vectorIr() {
  const decls = [];
  const named = new Map();
  const type = (s) => {
    if (typeof s === "string") return s === "str" ? "string" : s;
    const [kind, a, b] = s;
    if (kind === "opt") return { opt: type(a) };
    if (kind === "arr") return { array: type(a) };
    if (kind === "map") return { map: [type(a), type(b)] };
    const key = JSON.stringify(s);
    if (!named.has(key)) {
      const name = `${kind === "tuple" ? "T" : "E"}${named.size}`;
      named.set(key, name);
      const fields = (fs) => fs.map((f, i) => ({ name: `f${i}`, type: type(f) }));
      decls.push(kind === "tuple" ? { kind: "struct", name, fields: fields(a) } : { kind: "enum", name, cases: a.map((fs, i) => ({ name: `V${i}`, fields: fields(fs) })) });
    }
    return { ref: named.get(key) };
  };
  VECTORS.forEach((c, i) => {
    const t = type(c.s);
    decls.push({ kind: "function", name: `echo${i}`, params: [{ name: "v", type: t }], returns: t });
  });
  return parseIr({ version: 1, platform: "test", module: "vectors", decls });
}

/** A vector's value in the shape the `.gen.ts` declares (structs objects, enums { kind, f0… }). */
function genValue(s, j) {
  if (typeof s === "string") return codec(s).parse(j);
  const [kind, a, b] = s;
  if (kind === "opt") return j === null ? undefined : genValue(a, j);
  if (kind === "arr") return j.map((x) => genValue(a, x));
  if (kind === "map") return new Map(j.map(([k, v]) => [genValue(a, k), genValue(b, v)]));
  const fields = (fs, xs) => Object.fromEntries(fs.map((f, i) => [`f${i}`, genValue(f, xs[i])]));
  return kind === "tuple" ? fields(a, j) : { kind: `V${j.t}`, ...fields(a[j.t], j.f) };
}

test("shared vectors: a generated .gen.ts sends Rust bincode's bytes and decodes them back (loopback transport)", async () => {
  const ir = vectorIr();
  const names = ir.decls.filter((d) => d.kind === "function").map((d) => d.name);
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-vectors-"));
  const root = tmp.path;
  writeRuntime(root);
  writeFileSync(join(root, "vectors.gen.ts"), asTs(emitTs(reachable(ir, names), names)));
  const m = await import(pathToFileURL(join(root, "vectors.gen.ts")).href);
  const hexOf = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, "0")).join("");
  let expected = "";
  let seen = "";
  m.installTransport({
    call(method, request) {
      seen = `${method} ${hexOf(request)}`;
      return { bytes: bytes("00" + expected), attachments: [] };
    },
    callAsync() { throw new Error("no async call"); },
    execBatch() { throw new Error("no batch"); },
    callback() { throw new Error("no callback"); },
    release() { throw new Error("no handle"); },
  });
  VECTORS.forEach((c, i) => {
    const value = genValue(c.s, c.v);
    expected = c.b;
    const back = m[`echo${i}`](value);
    assert.equal(seen, `vectors:echo${i} ${c.b}`, `vector ${i}: the request bytes`);
    assert.deepEqual(back, value, `vector ${i}: the decoded reply`);
  });
});
