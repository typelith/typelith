// BUGS6: `w[i]` with a number key on a receiver that is not statically a typed array (ArrayLike<number>, a union of an
// array and a typed array, a type parameter) takes the element access of the receiver's runtime kind: arrays, strings,
// every typed array kind (also over a SharedArrayBuffer) and plain array-likes.
function rd(w: ArrayLike<number>, i: number) { return w[i]!; }
function rdMaybe(w: ArrayLike<number>, i: number): number | undefined { return w[i]; }
function rd2(w: readonly number[] | Int32Array, i: number) { return w[i]! + 1; }
function wr(w: number[] | Int32Array, i: number, v: number): void { w[i] = v; }
function wr2(w: number[] | Uint8Array, i: number, v: number): number | undefined { w[i] = v; return w[i]; }
function wrg<T extends number[] | Float64Array>(w: T, i: number, v: number): T { w[i] = v; return w; }

const i32 = new Int32Array([10, -20, 30]);
console.log(rd(i32, 0), rd(i32, 1), rd(i32, 2), rdMaybe(i32, 3), rdMaybe(i32, -1), rdMaybe(i32, 1.5));
console.log(rd2(i32, 1), rd2([5, 6], 1), rd2(new Int32Array(2), 0));
console.log(rd(new Uint8Array([255, 256, 257]), 1), rd(new Uint8ClampedArray([300, -5, 1.5]), 0), rdMaybe(new Uint8ClampedArray([300, -5, 1.5]), 2));
console.log(rd(new Int8Array([200]), 0), rd(new Int16Array([40000]), 0), rd(new Uint16Array([-1]), 0), rd(new Uint32Array([-1]), 0));
console.log(rd(new Float32Array([1.1]), 0), rd(new Float64Array([1.1]), 0));
const sab = new SharedArrayBuffer(8);
const shared = new Int32Array(sab);
shared[1] = 77;
console.log(rd(shared, 1), rd2(shared, 1), rd(new Uint8Array(sab), 4));
console.log(rd([1, 2, 3], 2), rd({ length: 2, 0: 10, 1: 20 }, 1), rdMaybe({ length: 1, 0: 9 }, 4));
const sub = new Int32Array(new ArrayBuffer(16), 4, 2);
sub[0] = 5;
console.log(rd(sub, 0), rdMaybe(sub, 2));

const a = new Int32Array(3);
wr(a, 1, 42);
wr(a, 5, 9);
wr(a, 2, 2 ** 32 + 7);
console.log(a[0], a[1], a[2], a.length);
const u8 = new Uint8Array(2);
console.log(wr2(u8, 0, 300), wr2([0], 0, 300), wr2(u8, 7, 1), u8[0]);
console.log(wrg(new Float64Array(2), 1, 2.5), wrg([1, 2], 0, 9));
