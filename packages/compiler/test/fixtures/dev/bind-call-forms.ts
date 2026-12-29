// `.call(null)` through a function union with this, and `.bind(r, ...xs)` with a dynamic spread
function whoA(this: { tag: string } | null): string { return this === null ? "null-a" : "a:" + this.tag; }
function whoB(this: { tag: string } | null): string { return this === null ? "null-b" : "b:" + this.tag; }
const pick: typeof whoA | typeof whoB = Math.random() < 2 ? whoB : whoA;
console.log(pick.call(null), pick.call({ tag: "t" }), whoA.call(null as { tag: string } | null));
function sum3(a: number, b: number, c: number): number { return a * 100 + b * 10 + c; }
const pair: [number, number] = [1, 2];
const f = sum3.bind(undefined, ...pair);
console.log(f(3));
function total(...ns: number[]): number { let t = 0; for (const n of ns) t = t * 10 + n; return t; }
const xs: number[] = [4, 5];
const g = total.bind(undefined, ...xs);
console.log(g(7, 8), g());
class Acc { base = 7; add(...ns: number[]): number { return this.base + ns.length; } }
const acc = new Acc();
const h = acc.add.bind(acc, ...xs);
console.log(h(1));
