// Key order of object literals built with spreads and shorthand properties.
const base = { b: 1, a: 2 };
const ext = { ...base, c: 3 };
console.log(Object.keys(ext), ext);
const front = { c: 3, ...base };
console.log(Object.keys(front), front);
const x = 10;
const y = 20;
const sh = { y, x };
console.log(Object.keys(sh), sh);
const over: { a: number; b: number } = { ...base, a: 9 };
console.log(over, JSON.stringify(over));
