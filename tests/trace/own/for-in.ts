// For...in over own enumerable string keys, in Object.keys order.
const o = { b: 1, a: 2, 10: "x", 2: "y" };
for (const k in o) console.log("obj", k);

class P {
  y = 2;
  constructor(public x: number) {}
  m(): number { return this.x; }
  get g(): number { return 1; }
}
class Q extends P {
  z = "z";
}
for (const k in new Q(1)) console.log("cls", k);

const arr = [10, 20, 30];
for (const i in arr) console.log("arr", i, typeof i, arr[Number(i)]);

const d: Record<string, number> = { one: 1, two: 2 };
for (const k in d) {
  if (k === "one") delete d["two"];
  console.log("dict", k);
}

let last = "";
for (last in { p: 1, q: 2 }) {}
console.log("last", last);

function keysOf<T extends object>(v: T): string[] {
  const r: string[] = [];
  for (const k in v) r.push(k);
  return r;
}
console.log(keysOf({ u: 1, v: [1] }).join(","), keysOf([7, 8]).join(","));

const maybe: { a: number } | null = Math.random() > 2 ? { a: 1 } : null;
for (const k in maybe) console.log("never", k);

const m = new Map<string, number>([["a", 1]]);
for (const k in m) console.log("map", k);

outer: for (const k in { s: 1, t: 2 }) {
  for (const j in [1, 2, 3]) {
    if (j === "1") continue outer;
    if (k === "t") break outer;
    console.log("nested", k, j);
  }
}
