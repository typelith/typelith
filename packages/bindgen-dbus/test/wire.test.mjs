// @typelith/bindgen-dbus's own Bincode-LE pieces (src/wire.ts): the request cursor, the envelopes, and `skip`, which cuts an
// execBatch program by D-Bus signature, checked against the bytes a generated module's runtime/bincode-le.ts writes.
import { test } from "node:test";
import assert from "node:assert/strict";

import { Cursor, Out, collectFds, errorReply, handleReply, skip, skipValue, typeEnd } from "../src/wire.ts";
import * as B from "../../compiler/src/bindgen/bincode-le.ts";

test("envelopes", () => {
  const h = new B.Reader(handleReply(7n));
  assert.equal(B.readU8(h), 0);
  assert.equal(B.readU8(h), 0);
  assert.equal(B.readU64(h), 7n);
  h.end();
  const bom = new Cursor(errorReply("\ufeffA", "").subarray(1));
  assert.equal(bom.str(), "\ufeffA", "a leading U+FEFF is data");
  const e = new B.Reader(errorReply("INTERNAL", "nope"));
  assert.deepEqual([B.readU8(e), B.readStr(e), B.readStr(e)], [1, "INTERNAL", "nope"]);
  e.end();
});

test("typeEnd walks complete types", () => {
  assert.equal(typeEnd("a{sv}u", 0), 5);
  assert.equal(typeEnd("(sa(ii))x", 0), 8);
  assert.equal(typeEnd("aay", 0), 3);
  assert.equal(typeEnd("h", 0), 1, "an fd handle is a u32");
  assert.throws(() => typeEnd("z", 0), /no Bincode form/);
  assert.throws(() => typeEnd("a{s", 0), /ends early|bad dict/);
});

test("skip steps over exactly the Bincode-LE of a signature", () => {
  const w = new B.Writer();
  B.writeStr(w, "parent");
  B.writeStr(w, "title");
  const variant = (w2, v) => {
    // DBusValue: u32 case + fields (crates/lith-dbus VARIANT_CASES)
    if (v.kind === "string") { B.writeTag(w2, 9); B.writeStr(w2, v.value); }
    else if (v.kind === "fd") { B.writeTag(w2, 17); B.writeU32(w2, v.value); }
    else if (v.kind === "bool") { B.writeTag(w2, 0); B.writeBool(w2, v.value); }
    else if (v.kind === "array") { B.writeTag(w2, 13); B.writeStr(w2, v.signature); B.writeArr(w2, v.items, variant); }
    else if (v.kind === "struct") { B.writeTag(w2, 15); B.writeArr(w2, v.fields, variant); }
    else if (v.kind === "variant") { B.writeTag(w2, 16); B.writeOpt(w2, v.value, variant); }
    else if (v.kind === "bytes") { B.writeTag(w2, 12); B.writeBytes(w2, v.value); }
    else if (v.kind === "dict") { B.writeTag(w2, 14); B.writeStr(w2, v.k); B.writeStr(w2, v.v); B.writeArr(w2, v.entries, (w3, [a, b]) => { variant(w3, a); variant(w3, b); }); }
  };
  B.writeMap(w, new Map([
    ["handle_token", { kind: "string", value: "t1" }],
    ["attachment_fds", { kind: "array", signature: "h", items: [{ kind: "fd", value: 73 }] }],
    ["multiple", { kind: "bool", value: true }],
    ["filters", { kind: "array", signature: "(sa(us))", items: [{ kind: "struct", fields: [{ kind: "string", value: "Images" }, { kind: "array", signature: "(us)", items: [] }] }] }],
    ["nested", { kind: "variant", value: { kind: "bytes", value: new Uint8Array([1, 2, 3]) } }],
    ["d", { kind: "dict", k: "s", v: "v", entries: [[{ kind: "string", value: "a" }, { kind: "variant", value: undefined }]] }],
  ]), B.writeStr, variant);
  B.writeU32(w, 9);
  B.writeArr(w, [[1, -2], [3, 4]], (w2, [a, b]) => { B.writeI32(w2, a); B.writeI32(w2, b); });
  B.writeBytes(w, new Uint8Array([9, 9]));
  const bytes = w.finish();
  const r = new Cursor(bytes);
  skip("ssa{sv}ua(ii)ay", r);
  r.end();
  assert.deepEqual(collectFds("ssa{sv}ua(ii)ay", bytes), [73]);
  // a short input fails instead of reading past it
  assert.throws(() => skip("ssa{sv}ua(ii)ay", new Cursor(bytes.subarray(0, bytes.length - 1))), RangeError);
  // invalid option tag (2 and 255) inside nested variant (tag 16) is rejected by both skip and exported skipValue
  for (const invalidTag of [2, 255]) {
    const badOpt = new B.Writer();
    B.writeTag(badOpt, 16);
    B.writeU8(badOpt, invalidTag);
    assert.throws(() => skip("v", new Cursor(badOpt.finish())), new RegExp(`invalid option tag ${invalidTag}`));
    assert.throws(() => skipValue(new Cursor(badOpt.finish())), new RegExp(`invalid option tag ${invalidTag}`));
  }
  // Out and Cursor round-trip primitives cleanly via @typelith/bindgen-runtime/bincode-le
  const out = new Out();
  out.bool(true);
  out.i32(-42);
  out.i64(-9007199254740993n);
  out.f64(3.25);
  out.blob(Uint8Array.of(4, 5));
  const cur = new Cursor(out.finish());
  assert.equal(cur.bool(), true);
  assert.equal(cur.i32(), -42);
  assert.equal(cur.i64(), -9007199254740993n);
  assert.equal(cur.f64(), 3.25);
  assert.deepEqual([...cur.blob()], [4, 5]);
  cur.end();
});
