// JSON objects with many keys (indexed lookups in the runtime): typed JSON.parse<T> into an
// interface with many fields, `in`, Object.keys order with many array-index keys, replacer
// property lists, and reviver deletions in a large object.
interface Wide {
  f0: number; f1: number; f2: number; f3: number; f4: number; f5: number; f6: number;
  f7: number; f8: number; f9: number; f10: number; f11: string; f12: boolean;
}
const parts: string[] = [];
for (let i = 0; i < 40; i++) parts.push(`"g${i}":${i}`);
for (let i = 12; i >= 0; i--) parts.push(i === 11 ? `"f11":"eleven"` : i === 12 ? `"f12":true` : `"f${i}":${i * 10}`);
const text = "{" + parts.join(",") + "}";
const w = JSON.parse<Wide>(text);
console.log(w.f0, w.f5, w.f10, w.f11, w.f12, w.f3 + w.f7);

const u = JSON.parse<unknown>(text) as object;
console.log("f9" in u, "g39" in u, "g40" in u, "" in u, Object.keys(u).length);
console.log(JSON.stringify(u, ["g3", "f11", "g20", "nope", "f0"]));

const nums: string[] = [];
for (let i = 0; i < 300; i++) nums.push(`"${(i * 37) % 301}":${i}`);
const withNums = JSON.parse<unknown>("{" + nums.join(",") + ',"b":1,"a":2,"10":-1}') as object;
const ks = Object.keys(withNums);
console.log(ks.length, ks.slice(0, 8).join(","), ks.slice(-4).join(","), "300" in withNums, "301" in withNums);

const revived = JSON.parse<unknown>(text, (k, v) => (k.startsWith("g") && k.length === 3 ? undefined : v)) as object;
console.log(Object.keys(revived).join(","));
console.log(JSON.stringify(revived, ["g15", "f2", "g5"]));
