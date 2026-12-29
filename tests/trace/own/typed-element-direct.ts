class UserBytes extends Uint8Array {
  mark = 0;
  __get(_i: number): number { return 99; }
  __set(_i: number, _v: number): void { console.log("hijacked"); }
}
const u = new UserBytes(2);
console.log("__get" in new Uint8Array(1), "__set" in new Float64Array(1));
u[0] = 257;
console.log(u[0], u.__get(0));
function roundTrip(a: Uint8Array | Int8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array): void {
  console.log(a[0] = 258.5, a[0], a[-1], a[0.5], a[8]);
}
roundTrip(new Uint8Array(1)); roundTrip(new Int8Array(1)); roundTrip(new Uint8ClampedArray(1));
roundTrip(new Int16Array(1)); roundTrip(new Uint16Array(1)); roundTrip(new Int32Array(1));
roundTrip(new Uint32Array(1)); roundTrip(new Float32Array(1)); roundTrip(new Float64Array(1));
const b = new ArrayBuffer(8);
const view = new Uint16Array(b, 2, 2);
view[0] = 513;
console.log(new Uint8Array(b)[2], new Uint8Array(b)[3], view[0]);
let conversions = 0;
const value = { valueOf(): number { conversions++; return 7; } };
function store(a: Uint8Array | unknown[], index: number, value: unknown): void { a[index] = value; }
store(u, 9, value);
console.log(conversions, u[9]);
function get(k: 0 | "length") { return new Uint8Array(3)[k]; }
function put(k: 0 | "mark", n: number) { u[k] = n; }
put(0, 259);
put("mark", 7);
if (get("length") !== 3 || get(0) !== 0 || u.mark !== 7 || u[0] !== 3) throw new Error("mixed typed array keys");
