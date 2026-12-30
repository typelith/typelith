// A constant index on a receiver that may be a typed array at run time: a union, an array-like
// interface, a type parameter, a pattern, a key of a literal type. Reads, writes and updates reach the elements.
type Bytes = number[] | Uint8Array;

function get(x: Bytes) { return x[0]; }
function set(x: Bytes) { x[0] = 2; return x; }
console.log(get([5]), get(new Uint8Array([7])), set([7]), set(new Uint8Array([7])));

function update(x: Bytes) {
  x[1]! += 250;
  x[2]!++;
  x[3] ??= 9;
  return x;
}
console.log(update([1, 10, 3, 4]), update(new Uint8Array([1, 10, 255, 4])));

function first(x: ArrayLike<number>) { return x[0]; }
console.log(first([1.5]), first(new Float64Array([2.5])), first({ length: 1, 0: 3.5 }), first(new Int8Array(0)));

function generic<T extends ArrayLike<number>>(x: T) { return x[1]; }
console.log(generic([1, 2]), generic(new Int16Array([1, -2])), generic({ length: 2, 0: 1, 1: 3 }));

function pattern(x: Bytes) {
  const { 0: a, 1: b, length } = x;
  return `${a} ${b} ${length}`;
}
console.log(pattern([1, 2]), pattern(new Uint8Array([3, 4, 5])), pattern(new Uint8Array(1)));

function keyed(x: Bytes, k: 0 | 1) { return x[k]; }
console.log(keyed([1, 2], 1), keyed(new Uint8Array([3, 4]), 1));
function keyedSet(x: Bytes, k: 0 | 1) { return (x[k] = 300); }
const bytes = new Uint8Array(2);
console.log(keyedSet(bytes, 1), bytes);

// The object in the union keeps its own properties and accessors.
class Pair {
  0 = 10;
  get 1() { return 11; }
  set 1(v: number) { console.log("set", v); }
}
function mixed(x: Pair | Uint8Array | number[]) { x[1] = x[0]! + 1; return x[1]; }
console.log(mixed(new Pair()), mixed(new Uint8Array([4, 5])), mixed([6, 7]));

// Past the end, negative and fractional indices.
function edge(x: number[] | Uint8Array) { return [x[9], x[-1], x[0.5]]; }
console.log(edge([1]), edge(new Uint8Array(1)));
function lost(x: Uint8Array | { 5?: number }) { x[5] = 1; return Object.keys(x).length; }
console.log(lost(new Uint8Array(2)));

// The value is evaluated once, after the receiver.
const log: string[] = [];
function recv(): Bytes { log.push("recv"); return new Uint8Array(1); }
function value() { log.push("value"); return 257; }
console.log((recv()[0] = value()), log.join());

console.log("0" in new Uint8Array(1), "1" in new Uint8Array(1), "0" in ([] as Bytes));
function nullable(x: Bytes | null | undefined) { return x?.[0]; }
console.log(nullable(new Uint8Array([8])), nullable(null), nullable([9]));
class Sub extends Uint8Array { head() { return this[0]; } }
function sub(x: Sub | string[]) { return x[0]; }
const s = new Sub(1);
s[0] = 6;
console.log(sub(s), sub(["a"]), s.head());
