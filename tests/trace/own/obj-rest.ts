// Object rest patterns over object literals and class instances.
const obj = { a: 1, b: "two", c: true, d: [1] };
const { a, ...rest } = obj;
console.log(a, rest);
const { b: bb, ...rest2 } = rest;
console.log(bb, rest2);
class P { x = 1; y = 2; z = 3; m(): number { return 0; } }
const { y, ...pr } = new P();
console.log(y, pr);

