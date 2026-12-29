// Object.keys / values / entries on object literals (source key order) and arrays.
const o = { zeta: 1, alpha: "a", mid: [1, 2] };
console.log(Object.keys(o));
console.log(Object.values(o));
console.log(Object.entries(o));
for (const [k, v] of Object.entries(o)) console.log(k, v);
const sorted = { a: 1, b: 2, c: 3 };
console.log(Object.keys(sorted), Object.values(sorted));
console.log(Object.keys({}), Object.values({}), Object.entries({}));
const arr = ["x", "y", "z"];
console.log(Object.keys(arr), Object.values(arr), Object.entries(arr));
const keys = Object.keys(o);
keys.push("extra");
console.log(keys, Object.keys(o));
const num = { "3": "c", "1": "a", b: "b", "2": "b2" };
console.log(Object.keys(num));
