// An accessor or a `this` method after a spread replaces the value the spread copied under the same key.
let reads = 0;
const source = { get x() { reads++; return 1; }, y: 3 };
const simple = { ...{ x: 1 }, get x(): number { return 2; } };
const dst = { ...source, z: 4, get x(): number { return 2; } };
const last = { ...{ y: 3, x: 1 }, get x(): number { return this.y; } };
const only = { ...{ a: 1 }, get x(): number { return 5; } };
console.log(simple.x, Object.keys(simple).join());
console.log(dst.x, dst.y, dst.z, reads, Object.keys(dst).join(), JSON.stringify(dst));
console.log(last.x, Object.keys(last).join(), only.x, Object.keys(only).join());
let stored = 0;
const pair = { before: 0, ...{ v: 9, w: 8 }, get v(): number { return stored; }, set v(n: number) { stored = n * 2; } };
pair.v = 4;
console.log(pair.v, stored, Object.keys(pair).join(), { ...pair }.v);
const base = { name: "base", run() { return "base"; }, extra: 1 };
const derived = { ...base, run() { return "derived " + this.extra; } };
console.log(derived.run(), derived.name, Object.keys(derived).join());
const full = { y: 1, x: 7 };
const wide: { y: number } = full;
const hidden = { ...wide, get x(): number { return 3; } };
console.log(hidden.x, hidden.y, Object.keys(hidden).join());
let threw = "";
try {
  const bad = { ...{ get x(): number { throw new Error("source getter"); } }, get x(): number { return 2; } };
  console.log(bad.x);
} catch (e) { threw = (e as Error).message; }
console.log(threw);
