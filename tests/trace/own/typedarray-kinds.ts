// all element kinds: one load / store each; index, conversion, out of range, overlapping views, copies across kinds.
type AnyView = Uint8Array | Int8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;
function dump(name: string, v: AnyView): void {
  console.log(name, v.length, v.byteLength, v.byteOffset, v.BYTES_PER_ELEMENT, v.join(","), v[-1], v[v.length], v[0.5]);
}
const inputs: number[] = [0, 1, -1, 127, 128, 255, 256, 1.5, 2.5, -1.5, 65535, 65536, 2147483647, 2147483648, 4294967295, 4294967296, 4294967297, 1e20, -1e20, NaN, Infinity, -Infinity, 0.1];
const u8 = new Uint8Array(inputs); dump("u8", u8);
const i8 = new Int8Array(inputs); dump("i8", i8);
const c8 = new Uint8ClampedArray(inputs); dump("c8", c8);
const i16 = new Int16Array(inputs); dump("i16", i16);
const u16 = new Uint16Array(inputs); dump("u16", u16);
const i32 = new Int32Array(inputs); dump("i32", i32);
const u32 = new Uint32Array(inputs); dump("u32", u32);
const f32 = new Float32Array(inputs); dump("f32", f32);
const f64 = new Float64Array(inputs); dump("f64", f64);

// index writes go through each kind's store; the value of the assignment expression is the right side
function writes(): void {
  const a = new Uint8ClampedArray(3); a[0] = 300; a[1] = -5; a[2] = 1.5; console.log(a.join());
  const b = new Int16Array(2); b[0] = 40000; console.log(b[0], (b[1] = 7), b[1], (b[9] = 8), b[9]);
  const c = new Uint32Array(1); c[0] = -1; console.log(c[0]!, c[0]! + 1);
  const d = new Float32Array(2); d[0] = 0.1; console.log(d[0]!, d[0] === 0.1);
  const e = new Float64Array(2); e[1] = 0.1; console.log(e[1]! + 0.2, e[1] as number);
  const k = new Int32Array(2); let n = 0; k[n++] = 5; k[n++] = 6; console.log(k.join(), n);
  try { console.log(new Float64Array(1)[1] === undefined); } catch (err) { console.log("threw"); }
}
writes();

// different kinds on one ArrayBuffer
const buf = new ArrayBuffer(16);
const bytes = new Uint8Array(buf);
const words = new Uint32Array(buf);
const halves = new Uint16Array(buf, 2, 3);
const doubles = new Float64Array(buf);
words[0] = 0x04030201;
console.log(bytes.join(), halves.byteOffset, halves.length, halves[0]);
doubles[1] = 1;
console.log(bytes.join(), words[3]);
halves[0] = 0xffff;
console.log(bytes[2], bytes[3], words[0]);

// range checks of construction
function tryNew(label: string, f: () => AnyView): void {
  try { const v = f(); console.log(label, "ok", v.length); }
  catch (e) { console.log(label, e instanceof RangeError ? "RangeError" : e instanceof TypeError ? "TypeError" : "other"); }
}
tryNew("misaligned offset", () => new Int32Array(new ArrayBuffer(16), 2));
tryNew("misaligned size", () => new Float64Array(new ArrayBuffer(15)));
tryNew("misaligned size, explicit length", () => new Float64Array(new ArrayBuffer(15), 0, 1));
tryNew("past the end", () => new Int16Array(new ArrayBuffer(4), 2, 2));
tryNew("offset past the end", () => new Int16Array(new ArrayBuffer(4), 6));
tryNew("exact", () => new Int16Array(new ArrayBuffer(4), 2, 1));

// across kinds: construction, set (including overlap), map and so on convert element by element
const src = new Float64Array([1.9, -1.9, 300, NaN]);
console.log(new Int8Array(src).join(), new Uint8ClampedArray(src).join(), new Int32Array(new Int8Array([-1, 2])).join());
const shared = new ArrayBuffer(8);
const s8 = new Uint8Array(shared);
const s16 = new Uint16Array(shared);
s8.set([1, 2, 3, 4, 5, 6, 7, 8]);
s8.set(s16, 1); // overlap: the source is read completely first (Uint16 elements take the low 8 bits)
console.log(s8.join());
const t32 = new Int32Array(4);
t32.set(new Uint8Array([200, 100]), 1);
console.log(t32.join());

// methods of multi-byte kinds
const w = new Int32Array([5, -3, 9, 0]);
console.log(w.slice(1, 3).join(), w.subarray(2).byteOffset, w.subarray(2).length, w.indexOf(9), w.includes(-3), w.at(-1));
w.copyWithin(0, 2); console.log(w.join());
w.fill(7, 1, 3); console.log(w.join());
console.log(w.map((x: number): number => x * 1.5).join(), w.filter((x: number): boolean => x > 6).join(), w.reduce((a: number, b: number): number => a + b));
console.log(new Float64Array([3, NaN, -1, Infinity, 0]).sort().join(), new Int16Array([3, -1, 2]).toSorted().join(), new Uint16Array([1, 2]).toReversed().join(), new Float32Array([1, 2]).with(0, 0.5).join());
console.log(new Float32Array([1.5, 2.5]).reverse().join(), Array.from(new Uint16Array([1, 2]).entries()).join(";"), Array.from(new Float64Array([0.5]).values()).join());
for (const x of new Float32Array([0.5, 0.25])) console.log(x);
console.log(Float64Array.BYTES_PER_ELEMENT, Int16Array.BYTES_PER_ELEMENT, Uint8ClampedArray.BYTES_PER_ELEMENT, Float64Array.from([1, 2], (x: number): number => x / 4).join(), Uint16Array.of(70000).join());
console.log(new Int32Array([1, 2]).toString(), ArrayBuffer.isView(new Int16Array(1)), ArrayBuffer.isView(new ArrayBuffer(1)));

// subclasses and unions: also correct when the receiver is not one static type
class Sub extends Int16Array { get first(): number { return this[0]!; } }
const sub = new Sub([40000, 2]);
console.log(sub.first, sub[1], sub.length, sub.BYTES_PER_ELEMENT);
function either(v: Int16Array | Float64Array, x: number): number | undefined { v[0] = x; return v[0]; }
console.log(either(new Int16Array(1), 70000), either(new Float64Array(1), 70000.5));
function generic<T extends Uint16Array>(v: T): number { v[0] = -1; return v[0]!; }
console.log(generic(new Uint16Array(1)));

// TextDecoder reads byte views (multi-byte kinds by their bytes)
console.log(new TextDecoder().decode(new Uint16Array([0x6948])), new TextDecoder().decode(new Uint8Array(new Uint32Array([0x21216948]).buffer)));
