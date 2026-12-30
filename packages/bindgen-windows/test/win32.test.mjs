import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const ffiStub = "data:text/javascript," + encodeURIComponent(`
  export function toBuffer() { return new Uint8Array(0); }
`);
const genStub = "data:text/javascript," + encodeURIComponent(`
  export const GMEM_ZEROINIT = 0x40;
  export function GetLastError() { return 0; }
  export function GetModuleFileNameW() { return 0; }
  export function GlobalAlloc() { return 0n; }
  export function GlobalFree() { return 0n; }
  export function lstrlenW() { return 0; }
`);

const stubs = new Map([
  ["lith:ffi", ffiStub],
  ["./gen/windows.gen.js", genStub],
]);

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/bindgen-windows/src/win32.ts")) {
      const target = stubs.get(specifier);
      if (target !== undefined) return { url: target, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const win32 = await import("../src/win32.ts");
hook.deregister();

test("readU32/writeU32/readI32/readPointer/writePointer enforce buffer bounds", () => {
  const buf = new Uint8Array(8);
  win32.writeU32(buf, 0, 0xdeadbeef);
  assert.equal(win32.readU32(buf, 0), 0xdeadbeef);
  assert.equal(win32.readI32(buf, 0), -559038737);
  win32.writePointer(buf, 0, 0x0123456789abcdefn);
  assert.equal(win32.readPointer(buf, 0), 0x0123456789abcdefn);

  for (const off of [-1, 5, 8, 1.5, Number.NaN]) {
    assert.throws(() => win32.readU32(buf, off), RangeError, `readU32(${off})`);
    assert.throws(() => win32.writeU32(buf, off, 1), RangeError, `writeU32(${off})`);
    assert.throws(() => win32.readI32(buf, off), RangeError, `readI32(${off})`);
  }
  for (const off of [-1, 1, 4, 8, 0.5, Number.NaN]) {
    assert.throws(() => win32.readPointer(buf, off), RangeError, `readPointer(${off})`);
    assert.throws(() => win32.writePointer(buf, off, 1n), RangeError, `writePointer(${off})`);
  }
});

test("a truncated wide field never ends in half a surrogate pair", () => {
  const field = new Uint8Array(8).fill(1);
  win32.writeWideField(field, 0, 4, "ab🚀");
  assert.deepEqual([...field], [97, 0, 98, 0, 0, 0, 0, 0]);
});

test("wide / fromWide round-trips ASCII, BMP, BOM, and surrogate pairs", () => {
  const sample = "\uFEFFC:\\Users\\ä✓🚀";
  const w = win32.wide(sample);
  assert.equal(w.length, (sample.length + 1) * 2);
  assert.equal(win32.fromWide(w, sample.length), sample);
  assert.equal(win32.fromWide(w.subarray(0, sample.length * 2)), sample);
  assert.equal(win32.fromWide(new Uint8Array(0)), "");
});

test("fromWide preserves lone surrogates losslessly and zero-pads when units > buffer", () => {
  const lone = "A\uD800B\uDC00C";
  const w = win32.wide(lone);
  assert.equal(win32.fromWide(w, lone.length), lone);
  assert.equal(win32.fromWide(new Uint8Array([0x41, 0x00]), 3), "A\u0000\u0000");
});
