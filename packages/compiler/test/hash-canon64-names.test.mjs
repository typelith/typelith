// Internal names (symbol mangling, sigHash sub-entry keys, serde helper names) and the watch MIR body digest use the
// non-cryptographic 64-bit CanonHash64 instead of truncated SHA-256; cache / CAS keys keep SHA-256. A collision of a minted name
// is an ICE, never a shared symbol: forced here through an injected digest.

import { test } from "node:test";
import assert from "node:assert/strict";

import { CheckedNameHashes, Sha256, canonHash64Hex, sha256Bytes } from "../src/hir/shared/hash.ts";
import { CanonHasher } from "../src/hir/types/int-tuples.ts";
import { hash16, sym } from "../src/emit/ir/m5-mangle.ts";

test("canonHash64Hex: fixed vectors (UTF-16 code units, lone surrogates included), 16 lower-case hex digits", () => {
  // Pinned: in Node and in the native compiler the hashes have to be exactly these.
  const vectors = [
    ["", "4ef2bf78d577f107"],
    ["x", "ffa8993d7742327e"],
    ["app:main.ts#main", "dd12ae04b0743b71"],
    ["é中\ud800", "db6deba74c44d9b8"],
    ["std:src/math.ts#Math$abs", "1bd3bb08737d6883"],
  ];
  for (const [text, hex] of vectors) assert.equal(canonHash64Hex(text), hex, JSON.stringify(text));
  const h = new CanonHasher();
  h.text("x");
  const { hi, lo } = h.finish(0);
  assert.equal(canonHash64Hex("x"), hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0"), "it is CanonHasher.text + finish(0)");
});

test("symbol names are the CanonHash64 of their key", () => {
  assert.equal(hash16("app:main.ts#main"), "dd12ae04b0743b71");
  assert.equal(sym.fn("app:main.ts#main"), "lithfn_dd12ae04b0743b71");
  assert.equal(sym.prop("get", "x"), "lith_pget.ffa8993d7742327e");
});

test("CheckedNameHashes: the same key re-mints its name; two keys on one digest are an ICE", () => {
  const real = new CheckedNameHashes("symbol name");
  assert.equal(real.hash("a"), real.hash("a"));
  assert.notEqual(real.hash("a"), real.hash("b"));
  // A digest that collides on everything: the first key owns the name, any other key is refused loudly.
  const forced = new CheckedNameHashes("symbol name", () => "0000000000000000");
  assert.equal(forced.hash("app:a.ts#f"), "0000000000000000");
  assert.equal(forced.hash("app:a.ts#f"), "0000000000000000");
  assert.throws(() => forced.hash("app:b.ts#g"), /^Error: \[ICE\] symbol name collision: 0000000000000000 is the digest of both "app:a.ts#f" and "app:b.ts#g"$/);
  const sig = new CheckedNameHashes("sigHash", (k) => k.length.toString(16).padStart(16, "0"));
  sig.hash("(a: string) => void");
  assert.throws(() => sig.hash("(b: number) => void"), /\[ICE\] sigHash collision/);
});

test("Sha256.updateU32LE reuses one scratch word and still hashes each value", () => {
  const sha = new Sha256().updateU32LE(1).updateU32LE(0xdeadbeef).updateU32LE(2);
  assert.equal(sha.digestHex(), sha256Bytes(new Uint8Array([1, 0, 0, 0, 0xef, 0xbe, 0xad, 0xde, 2, 0, 0, 0])));
});
