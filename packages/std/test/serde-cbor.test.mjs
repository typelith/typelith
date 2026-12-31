// RFC 8949 Appendix A examples, including integers outside binary64's
// exact range. Exercise the same cursor implementation used by typed reads.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./serde-cursor.js") return next("./serde-cursor.ts", context);
    return next(specifier, context);
  },
});
const { cborReader, cborWriter } = await import("../src/lith/serde-cbor.ts");
const { SerdeError, TAG_INT, TAG_ARRAY, TAG_BYTES } = await import("../src/lith/serde-cursor.ts");
hooks.deregister();

const reader = (hex) => cborReader(Uint8Array.fromHex(hex));

function vector(type, hex, expected) {
  const r = reader(hex);
  assert.deepEqual(r["read" + type](), expected, hex);
  r.finish();
  const w = cborWriter();
  w["write" + type](expected);
  assert.equal(w.finish().toHex(), hex, hex);
}

test("CBOR exact integers and bignums use the shortest unsigned magnitude", () => {
  for (const [hex, value] of [
    ["00", 0n], ["17", 23n], ["1818", 24n], ["1903e8", 1000n],
    ["1a000f4240", 1000000n], ["1b000000e8d4a51000", 1000000000000n],
    ["1bffffffffffffffff", 18446744073709551615n], ["20", -1n], ["3863", -100n],
    ["3903e7", -1000n], ["3bffffffffffffffff", -18446744073709551616n],
    ["c249010000000000000000", 18446744073709551616n],
    ["c349010000000000000000", -18446744073709551617n],
  ]) {
    assert.equal(reader(hex).tag(), TAG_INT);
    vector("Integer", hex, value);
    if (Number.isSafeInteger(Number(value))) vector("Float", hex, Number(value));
    else assert.throws(() => reader(hex).readFloat(64), SerdeError);
  }
  assert.equal(reader("d8025f4201024103ff").readInteger(), 0x010203n);
});

test("CBOR shortest lossless floats, special values and simple types", () => {
  for (const [hex, value] of [
    ["f98000", -0], ["f93e00", 1.5], ["f90001", 2 ** -24], ["f90400", 2 ** -14],
    ["fa47c35000", 100000], ["fa7f7fffff", 3.4028234663852886e38],
    ["fb3ff199999999999a", 1.1], ["fb7e37e43c8800759c", 1e300],
    ["f97c00", Infinity], ["f9fc00", -Infinity], ["f97e00", NaN],
  ]) {
    if (Number.isSafeInteger(value) && !Object.is(value, -0)) assert.equal(reader(hex).readFloat(64), value);
    else vector("Float", hex, value);
  }
  vector("Null", "f6", null);
  vector("Bool", "f4", false);
  vector("Bool", "f5", true);
});

test("CBOR text preserves a leading BOM, validates chunks, and grows output", () => {
  vector("String", "60", "");
  vector("String", "62c3bc", "ü");
  vector("String", "64f0908591", "𐅑");
  vector("String", "63efbbbf", "\ufeff");
  assert.equal(reader("7f657374726561646d696e67ff").readString(), "streaming");
  const value = "語😀".repeat(20000);
  const w = cborWriter();
  w.writeString(value);
  assert.equal(cborReader(w.finish()).readString(), value);
});

test("CBOR definite byte views alias a non-zero input offset, indefinite chunks concatenate", () => {
  const packet = Uint8Array.fromHex("aa4401020304bb");
  const r = cborReader(packet.subarray(1, 6));
  assert.equal(r.tag(), TAG_BYTES);
  const view = r.readBytes();
  assert.equal(view.buffer, packet.buffer);
  assert.equal(view.byteOffset, packet.byteOffset + 2);
  assert.equal(view.toHex(), "01020304");
  packet[2] = 0xfa;
  assert.equal(view[0], 0xfa);
  r.finish();
  vector("Bytes", "4401020304", Uint8Array.fromHex("01020304"));
  assert.equal(reader("5f42010243030405ff").readBytes().toHex(), "0102030405");
});

test("CBOR raw key routing, unknown subtree skip and speculative array retry", () => {
  const w = cborWriter();
  w.beginMap(-1);
  w.writeKey("a");
  w.beginArray(2);
  w.writeFloat(1, 64);
  w.writeFloat(2, 64);
  w.endArray();
  w.writeKey("b");
  w.beginArray(-1);
  w.writeFloat(1.1, 64);
  w.writeBytes(Uint8Array.fromHex("7f"));
  w.endArray();
  w.endMap();
  const input = w.finish();
  assert.equal(input.toHex(), "bf616182010261629ffb3ff199999999999a417fffff");
  const table = {
    lookup(data, start, end) {
      assert.equal(data, input);
      assert.equal(end - start, 1);
      return data[start] === 97 ? 0 : -1;
    },
  };
  const r = cborReader(input);
  const map = r.openMap();
  assert.equal(r.mapNextField(map, table), 0);
  const mark = r.saveMark();
  assert.equal(r.tag(), TAG_ARRAY);
  assert.ok(r.arrayNext(r.openArray()));
  assert.throws(() => r.readString(), SerdeError);
  r.restoreMark(mark);
  const array = r.openArray();
  const numbers = [];
  while (r.arrayNext(array)) numbers.push(r.readFloat(64));
  assert.deepEqual(numbers, [1, 2]);
  assert.equal(r.mapNextField(map, table), -1);
  assert.equal(r.key(), "b");
  r.skip();
  assert.equal(r.mapNextField(map, table), -2);
  r.finish();
});

test("CBOR malformed sequences, reserved arguments and truncation fail closed", () => {
  for (const hex of ["", "18", "1c", "1fff", "59010000", "5f60ff", "7f7fffff",
    "82f6", "9ff6", "bf6161ff", "c201", "fa0102", "ff", "f6f6", "5bffffffffffffffff"]) {
    const r = reader(hex);
    assert.throws(() => { r.skip(); r.finish(); }, SerdeError, hex);
  }
  for (const hex of ["61ff", "62c080", "7f61c361bcff"]) {
    assert.throws(() => reader(hex).readString(), SerdeError, hex);
  }
});
