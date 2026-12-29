// JSON.parse objects are ordinary objects: keys in JS order, writes / deletes / spread / reviver work on them.
const text = '{"z":1,"10":2,"a":{"k":[{"n":1},{"n":2}]},"2":3,"b":"s"}';
const v = JSON.parse(text) as { z: number; a: { k: { n: number }[] }; b: string; [k: string]: unknown };
console.log(Object.keys(v), v.z, v.a.k[1]!.n, v["10"], v.b);
v.z = 5;
v["new"] = { deep: true };
delete v["2"];
console.log(JSON.stringify(v), Object.keys(v));
const revived = JSON.parse(text, (k, x) => (k === "z" ? undefined : typeof x === "number" ? x * 10 : x));
console.log(JSON.stringify(revived));
console.log(JSON.stringify(JSON.parse(text), ["b", "z", "missing"]), JSON.stringify({ ...(JSON.parse('{"p":1,"q":2}') as Record<string, number>), r: 3 }));
const empty = JSON.parse("{}") as Record<string, number>;
empty["x"] = 1;
console.log(empty, Object.keys(empty).length, "x" in empty);
