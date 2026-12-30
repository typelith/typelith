// An object rest pattern does not read the keys that the pattern names.
let n = 0;
const v = { k: "x", get next(): number { return ++n; }, get other(): number { return n * 10; } };
const { next, ...others } = v;
console.log(next, others, n);
interface Shape { a: number; b?: string }
function rest(o: Shape) { const { a, ...r } = o; return [a, JSON.stringify(r), Object.keys(r).join()].join(" "); }
console.log(rest({ a: 1 }), rest({ a: 1, b: "b" }));
const wide = { a: 1, z: 1, get b() { n++; return "getter" + n; }, 2: "two" };
console.log(rest(wide), n);
class P { a = 1; b = "b"; c = 3; m() {} get g() { throw new Error("prototype"); } }
console.log(rest(new P()));
const log: string[] = [];
const noisy = { get a() { log.push("a"); return 1; }, get b() { log.push("b"); return "2"; }, get c() { log.push("c"); return 3; } };
const { b, ...tail } = noisy as { a: number; b: string; c: number };
console.log(b, tail, log.join());
const [first, ...items] = [1, 2, 3];
console.log(first, items);
