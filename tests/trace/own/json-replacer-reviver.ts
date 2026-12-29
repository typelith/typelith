// JSON.stringify: undefined results, replacer functions and property lists, toJSON
// properties; JSON.parse: reviver.
function f(): void {}
console.log(JSON.stringify(undefined) === undefined, JSON.stringify(f) === undefined, JSON.stringify(() => 1), JSON.stringify([f, undefined]));
console.log(JSON.stringify({ a: 1, b: 2, c: { a: 3, z: 4 } }, ["a", "c"]), JSON.stringify({ a: 1, b: "x" }, (k, v) => (typeof v === "number" ? v * 2 : v)));
console.log(JSON.stringify({ a: 1, b: [1, 2] }, (k, v) => (k === "b" ? undefined : v), 2));
console.log(JSON.stringify([1, "a", [2]], (k, v) => (k === "" ? v : typeof v === "string" ? v.toUpperCase() : v)));
const withToJSON = { x: 1, toJSON: (k: string) => "custom:" + k };
console.log(JSON.stringify({ w: withToJSON }), JSON.stringify([withToJSON]), JSON.stringify(withToJSON));
const parsed = JSON.parse<unknown>('[1,2,{"a":3,"b":4}]', (k, v) => (typeof v === "number" ? v + 1 : v));
console.log(JSON.stringify(parsed));
console.log(JSON.stringify(JSON.parse<unknown>('{"a":1,"b":2,"c":{"d":3}}', (k, v) => (k === "b" ? undefined : v))));
const keys: string[] = [];
JSON.parse<unknown>('{"x":[10,{"y":true}],"z":null}', (k, v) => {
  keys.push(k);
  return v;
});
console.log(keys);
const p: { a: number; self: unknown } = { a: 1, self: null };
p.self = p;
try {
  JSON.stringify(p);
} catch (e) {
  console.log((e as Error).name);
}
