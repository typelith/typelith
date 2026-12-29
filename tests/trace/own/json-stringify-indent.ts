// JSON.stringify with the space argument: numbers (clamped to 10), strings (first 10 chars).
const v = { a: [1, 2, { b: [] as number[], c: {} }], d: "x", e: [[]] as number[][] };
console.log(JSON.stringify(v, null, 2));
console.log(JSON.stringify(v, null, 0));
console.log(JSON.stringify(v, null, 1));
console.log(JSON.stringify([1, [2, [3]]], null, 4));
console.log(JSON.stringify({ deep: { deeper: { deepest: 1 } } }, null, 20));
console.log(JSON.stringify({ a: 1, b: [true] }, null, "\t"));
console.log(JSON.stringify({ a: 1, b: [true] }, null, "--"));
console.log(JSON.stringify({ a: 1 }, null, "abcdefghijklmnop"));
console.log(JSON.stringify([], null, 2), JSON.stringify({}, null, 2));
console.log(JSON.stringify({ a: 1 }, null, -5), JSON.stringify({ a: 1 }, null, 2.9));
console.log(JSON.stringify("str", null, 2), JSON.stringify(5, null, 2));
