// for..in: plain objects, arrays, a dictionary with a delete inside the loop, a generic value, a label,
// and an existing binding as the loop variable.
const o = { a: 1, b: 2 };
const keys: string[] = [];
for (const k in o) keys.push(k);
for (const i in [7, 8]) keys.push(i);
const d: Record<string, number> = { x: 1, y: 2, z: 3 };
for (const k in d) {
  if (k === "x") delete d["y"];
  keys.push(k);
}
function keysOf<T extends object>(v: T): string[] {
  const r: string[] = [];
  for (const k in v) r.push(k);
  return r;
}
let last = "";
outer: for (const k in d) {
  for (last in o) {
    if (last === "a") continue outer;
  }
}
console.log(keys.join(","), keysOf({ u: 1 }).join(","), last);
