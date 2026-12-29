// JSON.stringify: unusual keys, numeric-like keys, empty keys (JS key order: integer keys first).
const o = { "b": 1, "2": "two", "a": 3, "1": "one", "": "empty", "with space": true };
console.log(JSON.stringify(o));
console.log(Object.keys(o));
const p = { "10": 1, "9": 2, "01": 3, "-1": 4, "x": 5 };
console.log(JSON.stringify(p));
console.log(JSON.stringify(p, null, 1));
