// JSON.stringify of object literals: key order is source order, undefined/function members are omitted.
const o = { b: 1, a: "x", c: true };
console.log(JSON.stringify(o));
console.log(JSON.stringify({}));
console.log(JSON.stringify({ z: { y: { x: [1, { w: null }] } } }));
const u: { a: number; b: string | undefined; c: number } = { a: 1, b: undefined, c: 3 };
console.log(JSON.stringify(u));
const withFn = { name: "f", run: (x: number): number => x + 1, last: 0 };
console.log(JSON.stringify(withFn), withFn.run(1));
const pt: { x: number; y: number } = { y: 2, x: 1 };
console.log(JSON.stringify(pt));
console.log(JSON.stringify([{ id: 1 }, { id: 2 }]));
