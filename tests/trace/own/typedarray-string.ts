// Implicit string conversion and Node-style inspection share every element kind.
type View = Uint8Array | Int8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;
function show(v: View): void {
  console.log(String(v), `view=${v}`, v);
}
show(new Uint8Array([0, 255]));
show(new Int8Array([-128, 127]));
show(new Uint8ClampedArray([0, 300]));
show(new Int16Array([-32768, 32767]));
show(new Uint16Array([0, 65535]));
show(new Int32Array([-2147483648, 2147483647]));
show(new Uint32Array([0, 4294967295]));
show(new Float32Array([0.5, NaN, Infinity]));
show(new Float64Array([-0.5, NaN, -Infinity]));
show(new Float64Array(0));
show(new Uint8Array(new Uint8Array([9, 1, 2, 8]).buffer, 1, 2));
console.log(new Int16Array(20).fill(12));
console.log(new Uint8Array(102));
console.log({ v: new Float32Array([1.5, 2.5]) });
console.log([[[new Uint8Array([1])]]]);
class Custom extends Int16Array { override join(): string { return "custom"; } }
show(new Custom([1, 2]));
// Both float views observe the sign bit in their backing bytes.
const buffer = new ArrayBuffer(8);
const bytes = new Uint8Array(buffer);
bytes[3] = 128;
const f32 = new Float32Array(buffer, 0, 1);
console.log(f32[0], 1 / f32[0]!, f32.at(0), String(f32), `${f32}`, f32);
bytes[3] = 0;
bytes[7] = 128;
const f64 = new Float64Array(buffer);
console.log(f64[0], 1 / f64[0]!, f64.at(0), String(f64), `${f64}`, f64);
console.log(bytes.join());
f32[0] = -1e-50;
console.log("float32 underflow", 1 / f32[0]!);

class StringOverride extends Uint8Array { override toString(): string { return "override"; } }
const override = new StringOverride([1, 2]);
console.log(String(override), `${override}`);
class PrivateSlots extends Uint8Array {
  override get length(): number { throw new Error("length must not be read"); }
  override get buffer(): ArrayBuffer { throw new Error("buffer must not be read"); }
}
const privateSlots = new PrivateSlots([1, 2]);
console.log(String(privateSlots), `${privateSlots}`);
