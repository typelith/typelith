// The arrow function synthesized by `.bind`: its parameter list matches the type of the bind result (the checker's `(...args: B) => R`, tuple rest),
// the inner call re-splits arguments by the bound function's signature; bind of `function (this: T)`; method value bind on the same receiver; `this: T | null` takes a real
// `null`. A module (`export {}`) is strict mode, so this of `.call(null)` in Node is null.
class Counter {
  n: number;
  constructor(n: number) { this.n = n; }
  add(a: number, b: string): string { return b + (this.n + a); }
}
function add(a: number, b: number): number { return a + b; }
const add1 = add.bind(null, 1);
console.log(add1(2));
const addNone = add.bind(undefined);
console.log(addNone(3, 4));
const addBoth = add.bind(undefined, 5, 6);
console.log(addBoth());

function getN(this: Counter): number { return this.n; }
const c = new Counter(7);
const g = getN.bind(c);
console.log(g());
function scale(this: Counter, k: number, j: number): number { return this.n * k + j; }
const s = scale.bind(c, 2);
console.log(s(1), s(10));

const m = c.add.bind(c);
console.log(m(1, "x"));
const m2 = c.add.bind(c, 2);
console.log(m2("y"));
console.log(c.add.bind(c, 3)("z"));

function count(this: Counter, ...xs: number[]): number { return this.n + xs.length; }
const r = count.bind(c, 1, 2);
console.log(r(), r(3, 4));
function opt(a: number, b?: number): string { return `${a}:${b}`; }
const o = opt.bind(undefined, 1);
console.log(o(), o(2));

function isNull(this: Counter | null): boolean { return this === null; }
console.log(isNull.call(null), isNull.call(c), isNull.apply(null, []));
const bn = isNull.bind(null);
console.log(bn(), isNull.bind(c)());
export {};
