type K = "a" | "b";
function pick(b: boolean): K { return b ? "a" : "b"; }
const r: Record<K, number> = { a: 1, b: 2 };
for (const b of [true, false]) {
  const k = pick(b);
  console.log(r[k]);
  console.log(r[k] = 3, r[k] += 4, r[k]++, ++r[k]);
}
enum C { Red = -1, Blue = 4 }
function color(b: boolean): C { return b ? C.Red : C.Blue; }
const colors: Record<C, string> = { [-1]: "red", 4: "blue" };
for (const b of [true, false]) {
  const c = color(b);
  console.log(colors[c], colors[c] = "new", colors[c] += "!");
}
interface Mixed { a: number; b: string }
const mixed: Mixed = { a: 8, b: "eight" };
console.log(mixed[pick(true)], mixed[pick(false)]);
class Pair {
  a = 10;
  b = 20;
}
const pair = new Pair();
console.log(pair[pick(false)] += 5, pair[pick(false)]);
class Accessors {
  value = 0;
  get a(): number { console.log("get a"); return this.value; }
  set a(v: number) { console.log("set a", v); this.value = v; }
  get b(): number { console.log("get b"); return this.value; }
  set b(v: number) { console.log("set b", v); this.value = v; }
}
const accessors = new Accessors();
console.log(accessors[pick(false)] += 9);
let receiver = r;
let key: K = "a";
function recv(): Record<K, number> { console.log("receiver"); return receiver; }
function index(): K { console.log("key"); receiver = { a: 100, b: 200 }; return key; }
function rhs(): number { console.log("rhs"); key = "b"; return 7; }
console.log(recv()[index()] += rhs(), r.a, receiver.a);
receiver = r;
key = "a";
console.log(recv()[index()] = rhs(), r.a, receiver.a);
const logical: Record<K, number | undefined> = { a: undefined, b: 0 };
console.log(logical[pick(true)] ??= 6, logical[pick(true)] ??= 99);
console.log(logical[pick(false)] ||= 8, logical[pick(false)] &&= 9);
const mixedKeys: { 1: number; x: number } = { 1: 12, x: 13 };
function mixedKey(b: boolean): 1 | "x" { return b ? 1 : "x"; }
console.log(mixedKeys[mixedKey(true)], mixedKeys[mixedKey(false)] += 1);
class Heterogeneous { a = 15; b = "fifteen"; }
const heterogeneous = new Heterogeneous();
console.log(heterogeneous[pick(true)], heterogeneous[pick(false)]);
function unionObject(b: boolean): { a: number; b: number; c: boolean } | { a: number; b: number; d: string } {
  return b ? { a: 21, b: 22, c: true } : { a: 31, b: 32, d: "d" };
}
for (const b of [true, false]) {
  const o = unionObject(b);
  console.log(o[pick(b)], o[pick(b)] += 1);
}
