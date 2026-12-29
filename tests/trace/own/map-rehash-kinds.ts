// Rebuilding a table (growth, shrink after deletes, compaction of dead entries) keeps every storage kind's
// keys / values and the insertion order: number, boolean, string and mixed keys; number, boolean and object values.
function dump(label: string, m: Map<unknown, unknown>): void {
  const parts: string[] = [];
  for (const [k, v] of m) parts.push(String(k) + "=" + String(v));
  console.log(label, m.size, parts.join(","));
}

// numbers: growth with no deletes (whole-array copy), then deletes (compaction), then growth again
const nm = new Map<number, number>();
for (let i = 0; i < 20; i++) nm.set(i * 2.5, i);
dump("n-grow", nm as Map<unknown, unknown>);
for (let i = 0; i < 20; i += 3) nm.delete(i * 2.5);
for (let i = 20; i < 50; i++) nm.set(i * 2.5, -i);
dump("n-compact", nm as Map<unknown, unknown>);
nm.set(NaN, 1);
nm.set(-0, 2);
nm.delete(5);
for (let i = 0; i < 40; i++) nm.set(1000 + i, i);
console.log(nm.get(NaN), nm.get(0), nm.has(5), nm.get(1039), nm.size);
for (let i = 0; i < 60; i++) nm.delete(i * 2.5);
for (let i = 0; i < 60; i++) nm.delete(1000 + i);
dump("n-shrunk", nm as Map<unknown, unknown>);

// booleans keys and values
const bm = new Map<boolean, boolean>();
bm.set(true, false);
bm.set(false, true);
bm.delete(true);
bm.set(true, true);
dump("b", bm as Map<unknown, unknown>);
const bs = new Set<boolean>();
bs.add(false);
bs.add(true);
bs.delete(false);
bs.add(false);
console.log(bs.size, bs.has(true), bs.has(false), Array.from(bs).join(","));

// string keys with number values, object values, with deletes in between
class P {
  constructor(public n: number) {}
}
const om = new Map<string, P>();
for (let i = 0; i < 30; i++) om.set("p" + i, new P(i));
for (let i = 0; i < 30; i += 2) om.delete("p" + i);
for (let i = 30; i < 70; i++) om.set("p" + i, new P(i));
let sum = 0;
let first = "";
for (const [k, v] of om) {
  sum += v.n;
  if (first === "") first = k;
}
console.log(om.size, sum, first, om.get("p1")!.n, om.get("p68")!.n, om.has("p2"));

// mixed keys
const mm = new Map<unknown, unknown>();
const o1 = { a: 1 };
for (let i = 0; i < 12; i++) {
  mm.set(i, "n" + i);
  mm.set("s" + i, i);
  mm.set(i % 2 === 0, "b" + i);
}
mm.set(o1, "obj");
mm.set(null, "null");
for (let i = 0; i < 12; i += 2) {
  mm.delete(i);
  mm.delete("s" + (i + 1));
}
for (let i = 12; i < 40; i++) mm.set(i, i);
dump("mixed", mm);
console.log(mm.get(o1), mm.get(null), mm.get(3), mm.has(4), mm.get("s4"), mm.get("s5"));

// a live iterator survives the compaction triggered by its own deletions
const lm = new Map<number, number>();
for (let i = 0; i < 16; i++) lm.set(i, i * i);
const out: number[] = [];
for (const [k] of lm) {
  out.push(k);
  if (k === 3) {
    for (let j = 0; j < 8; j++) lm.delete(j);
    for (let j = 100; j < 120; j++) lm.set(j, j);
  }
  if (out.length > 80) break;
}
console.log(out.join(","));
