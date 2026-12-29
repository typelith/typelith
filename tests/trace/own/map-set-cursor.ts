// G1: direct collection loops retain live positions across deletion, growth, compaction and clear.
function fill(): Map<number, number> {
  const m = new Map<number, number>();
  for (let i = 0; i < 64; i++) m.set(i, i * 10);
  return m;
}
function mutate(m: Map<number, number>, k: number): void {
  if (k === 3) {
    for (let i = 0; i < 60; i++) if (i !== 3) m.delete(i);
    for (let i = 100; i < 180; i++) m.set(i, i * 10);
    for (let i = 100; i < 175; i++) m.delete(i);
  }
  if (k === 61) { m.delete(62); m.set(63, 999); }
  if (k === 175) { m.clear(); m.set(200, 2000); m.set(201, 2010); }
  if (k === 200) { m.delete(200); m.set(202, 2020); }
}
function maps(): void {
  let m = fill();
  let seen = "";
  for (const [k, v] of m) { seen += k + ":" + v + ","; mutate(m, k); }
  console.log("map", seen);
  m = fill(); seen = "";
  for (const [k, v] of m.entries()) { seen += k + ":" + v + ","; mutate(m, k); }
  console.log("entries", seen);
  m = fill(); seen = "";
  for (const k of m.keys()) { seen += k + ","; mutate(m, k); }
  console.log("keys", seen);
  m = fill(); seen = "";
  for (const v of m.values()) { seen += v + ","; mutate(m, v / 10); }
  console.log("values", seen);
  m = fill(); seen = "";
  m.forEach((v, k, receiver) => { seen += k + ":" + v + ","; mutate(receiver, k); });
  console.log("each", seen);
}
function sets(): void {
  for (let mode = 0; mode < 5; mode++) {
    const s = new Set<number>();
    for (let i = 0; i < 64; i++) s.add(i);
    let seen = "";
    const visit = (x: number): void => {
      seen += x + ",";
      if (x === 3) {
        for (let i = 0; i < 60; i++) s.delete(i);
        for (let i = 100; i < 180; i++) s.add(i);
        for (let i = 100; i < 175; i++) s.delete(i);
      }
      if (x === 175) { s.clear(); s.add(200); s.add(201); }
    };
    if (mode === 0) for (const x of s) visit(x);
    if (mode === 1) for (const x of s.keys()) visit(x);
    if (mode === 2) for (const x of s.values()) visit(x);
    if (mode === 3) for (const [x, y] of s.entries()) { console.log("pair", x === y); visit(x); }
    if (mode === 4) s.forEach((x, y, receiver) => { console.log("each args", x === y, receiver === s); visit(x); });
    console.log("set", mode, seen);
  }
}
function exits(m: Map<number, number>): string {
  let seen = "";
  outer: for (const [k, v] of m) {
    try {
      for (const x of m.keys()) { if (k === 0 && x === 0) continue outer; break; }
      seen += v;
    } finally { seen += "f"; }
    if (k === 2) break;
  }
  try { for (const v of m.values()) { if (v === 10) throw new Error("stop"); } }
  catch (e) { seen += (e as Error).message; }
  for (const [k, v] of m.entries()) { if (k === 1) return seen + v; }
  return seen;
}
function bindings(): void {
  const m = new Map<number, number>(); m.set(1, 10); m.set(2, 20);
  const fs: (() => number)[] = [];
  for (const [k, v] of m) fs.push(() => k + v);
  console.log("closures", fs[0]!(), fs[1]!());
  for (const [k = 7, v = 8] of m) console.log("defaults", k, v);
  for (const entry of m.entries()) console.log("entry array", entry[0], entry[1]);
  class Sub extends Map<number, number> { override values(): MapIterator<number> { return new Map([[9, 99]]).values(); } }
  const sub = new Sub(); sub.set(1, 1);
  for (const v of sub.values()) console.log("subclass", v);
  const unknownSource: unknown = m;
  for (const [k, v] of unknownSource as Iterable<[number, number]>) console.log("unknown", k, v);
  let calls = 0;
  const source = (): Map<number, number> => { calls++; return m; };
  for (const k of source().keys()) { m.set(3, 30); if (k === 2) break; }
  console.log("source once", calls);
}
maps(); sets(); console.log("exits", exits(fill())); bindings();

function* suspended(m: Map<number, number>): Generator<number, number | void> {
  try {
    for (const [k, v] of m) {
      yield k + v;
      if (k === 1) continue;
      if (k === 200) return;
    }
  } finally { console.log("generator finally"); }
}
async function asyncCursor(): Promise<void> {
  const m = new Map<number, number>(); m.set(1, 10); m.set(2, 20);
  for (const k of m.keys()) {
    await Promise.resolve();
    console.log("async key", k);
    if (k === 1) { m.clear(); m.set(3, 30); }
  }
  for (const v of m.values()) console.log("async plain", v);
  const s = new Set([1, 2]);
  for (const [x, y] of s.entries()) { await Promise.resolve(); console.log("async set", x, y); }
}
async function main(): Promise<void> {
  const m = fill();
  const it = suspended(m);
  console.log("yield", it.next().value);
  mutate(m, 3);
  console.log("yield", it.next().value);
  m.clear(); m.set(200, 2000);
  console.log("yield", it.next().value, it.next().done);
  const early = suspended(fill()); early.next(); console.log("return", early.return(9).value);
  const throwing = suspended(fill()); throwing.next();
  try { throwing.throw(new Error("injected")); } catch (e) { console.log((e as Error).message); }
  await asyncCursor();
}
main();
