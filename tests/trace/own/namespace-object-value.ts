// A namespace object of the library (`Math`, `JSON`, …) as a value has its functions and constants.
function abs(m: Math) { return m.abs(-2) + m.max(1, 5, 3); }
console.log(abs(Math), typeof Math, String(Math));
function pi(m: { readonly PI: number; sqrt(x: number): number }) { return m.PI + m.sqrt(4); }
console.log(pi(Math), pi({ PI: 1, sqrt: (x) => x }));
function text(j: JSON, v: unknown) { return j.stringify(v); }
console.log(text(JSON, { a: 1 }), typeof JSON);
function parse(j: { parse(s: string): unknown }) { return j.parse("[1,2]"); }
console.log(parse(JSON), parse({ parse: (s) => s.length }));
const table = { m: Math, j: JSON };
console.log(table.m.floor(2.7), table.j.stringify("x"));
const pick = (b: boolean) => (b ? Math.min : Math.max);
console.log(pick(true)(1, 2), pick(false)(1, 2));
console.log(Object.keys(Math).length, "abs" in Math, JSON.stringify(Math));
function same(a: Math, b: Math) { return a === b; }
console.log(same(Math, Math));
