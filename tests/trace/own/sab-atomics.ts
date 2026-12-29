// SharedArrayBuffer and Atomics in one isolate.
const sab = new SharedArrayBuffer(16);
console.log(sab.byteLength, sab.growable, sab instanceof SharedArrayBuffer, String(sab));
const zero = new SharedArrayBuffer(0);
console.log(zero.byteLength, new Uint8Array(zero).length);

// Views of every kind share the bytes.
const u8 = new Uint8Array(sab);
const i32 = new Int32Array(sab, 4, 2);
const dv = new DataView(sab, 8);
u8[4] = 1;
u8[5] = 2;
console.log(i32[0], i32.buffer === sab, dv.buffer === sab, i32.byteOffset, dv.byteLength);
dv.setUint32(0, 0xdeadbeef, true);
console.log(u8[8], u8[11], new Uint32Array(sab, 8, 1)[0]);
const f64 = new Float64Array(sab, 8, 1);
f64[0] = 1.5;
console.log(dv.getFloat64(0, true));

// slice copies into a new SharedArrayBuffer.
const part = sab.slice(4, 8);
console.log(part instanceof SharedArrayBuffer, part.byteLength, new Uint8Array(part)[0]);
u8[4] = 9;
console.log(new Uint8Array(part)[0]);

// structuredClone: another object over the same memory.
const copy = structuredClone(sab);
console.log(copy === sab, copy.byteLength);
new Uint8Array(copy)[0] = 77;
console.log(u8[0]);
const view = structuredClone(u8);
view[1] = 66;
console.log(u8[1], view.buffer === sab);

// Atomics: every operation, element widths and signs.
const a = new Int32Array(new SharedArrayBuffer(16));
console.log(Atomics.store(a, 0, 9), Atomics.add(a, 0, 5), Atomics.load(a, 0));
console.log(Atomics.sub(a, 0, 1), Atomics.and(a, 0, 12), Atomics.or(a, 0, 1), Atomics.xor(a, 0, 3), Atomics.load(a, 0));
console.log(Atomics.exchange(a, 0, -1), Atomics.compareExchange(a, 0, 3, 7), Atomics.compareExchange(a, 0, -1, 7), Atomics.load(a, 0));
console.log(Atomics.store(a, 1, -1.7), Atomics.store(a, 2, 2 ** 32 + 5), Atomics.load(a, 1), Atomics.load(a, 2));
const u16 = new Uint16Array(new SharedArrayBuffer(4));
console.log(Atomics.store(u16, 0, 70000), Atomics.load(u16, 0), Atomics.add(u16, 0, -5), Atomics.load(u16, 0));
const i8 = new Int8Array(new SharedArrayBuffer(4));
console.log(Atomics.store(i8, 3, 200), Atomics.load(i8, 3), Atomics.sub(i8, 3, 1), Atomics.load(i8, 3));
const u32 = new Uint32Array(new SharedArrayBuffer(8));
console.log(Atomics.sub(u32, 1, 1), Atomics.load(u32, 1));
console.log(Atomics.isLockFree(1), Atomics.isLockFree(2), Atomics.isLockFree(3), Atomics.isLockFree(4));

// wait / notify without other threads: values, timeouts, counts.
console.log(Atomics.wait(a, 3, 1, 0), Atomics.wait(a, 3, 0, 0), Atomics.wait(a, 3, 0, 1));
console.log(Atomics.notify(a, 3), Atomics.notify(a, 3, 2), Atomics.notify(new Int32Array(4), 0, 1));

// Atomics on an ArrayBuffer (not shared) work, except wait. (Non-integer views and wait / notify on anything but an
// Int32Array are type errors: the lib's signatures, and the classes are nominal.)
const plain = new Int32Array(4);
console.log(Atomics.add(plain, 1, 3), Atomics.load(plain, 1));

function fail(f: () => unknown): void {
  try {
    console.log(f());
  } catch (e) {
    console.log((e as Error).name + ": " + (e as Error).message);
  }
}
fail(() => Atomics.wait(plain, 0, 0, 0));
fail(() => Atomics.load(a, 4));
fail(() => Atomics.load(a, -1));
fail(() => new SharedArrayBuffer(-1));
