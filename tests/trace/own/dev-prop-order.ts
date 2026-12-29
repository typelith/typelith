// Object spread copies the own keys in the source object's own (runtime) order, as in JS.
// The property order of an object spread `{ ...o }`: ts2c follows the declaration order in o's static type, V8 follows o's own order (the order written when the object was built). Object literals themselves, Object.keys,
// for...in and JSON.stringify read the object's own order, the same in both (first four lines). Compatibility is deliberately not forced (the element spread of lapis therefore sorts by property name,
// tests/lapis/traces/core/spread.tsx).
interface P {
  a: number;
  b: string;
  c?: boolean;
}
const o: P = { b: "x", a: 1 };
console.log(Object.keys(o).join(","));
const q: P = { c: true, b: "y", a: 2 };
console.log(JSON.stringify(q));
const ks: string[] = [];
for (const k in q) ks.push(k);
console.log(ks.join(","));
function make(): { z: number; y: number } {
  return { y: 1, z: 2 };
}
console.log(Object.keys(make()).join(","));
console.log(JSON.stringify({ ...q }));
function copy(x: P): P {
  return { ...x, a: 3 };
}
console.log(Object.keys(copy({ b: "z", a: 0 })).join(","));
