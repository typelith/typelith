// WeakMap / WeakSet with many tables per key: past 8 tables a key's entries switch from a
// chain to a hash table on the table id (packages/std/src/collections/weak.ts). Covers the switch, growth,
// deletes in both modes, re-insertion after delete, and many keys per table.
class Key {
  constructor(public id: number) {}
}

const keys: Key[] = [];
for (let i = 0; i < 50; i++) keys.push(new Key(i));
const hub = new Key(-1);

// one hub key in 200 tables, every table also holding a few ordinary keys
const tables: WeakMap<Key, number>[] = [];
for (let t = 0; t < 200; t++) {
  const m = new WeakMap<Key, number>();
  m.set(hub, t * 2);
  m.set(keys[t % 50]!, t);
  tables.push(m);
}
let sum = 0;
let hits = 0;
for (let t = 0; t < 200; t++) {
  const m = tables[t]!;
  sum += m.get(hub)!;
  for (let k = 0; k < 50; k++) if (m.has(keys[k]!)) hits++;
}
console.log("sum", sum, "hits", hits);

// check the switch point exactly: after 1..12 tables, every table still answers
for (let n = 1; n <= 12; n++) {
  const k = new Key(1000 + n);
  const ts: WeakMap<Key, number>[] = [];
  for (let t = 0; t < n; t++) {
    const m = new WeakMap<Key, number>();
    m.set(k, t);
    ts.push(m);
  }
  let ok = true;
  for (let t = 0; t < n; t++) if (ts[t]!.get(k) !== t) ok = false;
  // a table the key is not in
  if (new WeakMap<Key, number>().has(k)) ok = false;
  console.log(n, ok);
}

// deletes: every third table drops the hub, then lookups, then re-insertion
let deleted = 0;
for (let t = 0; t < 200; t += 3) if (tables[t]!.delete(hub)) deleted++;
let present = 0;
let wrong = 0;
for (let t = 0; t < 200; t++) {
  const m = tables[t]!;
  const v = m.get(hub);
  if (t % 3 === 0) {
    if (v !== undefined || m.has(hub)) wrong++;
  } else {
    present++;
    if (v !== t * 2) wrong++;
  }
}
console.log("deleted", deleted, "present", present, "wrong", wrong);
console.log(tables[3]!.delete(hub), tables[4]!.delete(hub), tables[4]!.delete(hub));
for (let t = 0; t < 200; t += 3) tables[t]!.set(hub, -t);
let s2 = 0;
for (let t = 0; t < 200; t++) {
  const v = tables[t]!.get(hub);
  if (v !== undefined) s2 += v;
}
console.log("after reinsert", s2, tables[4]!.has(hub), tables[5]!.get(hub));

// churn: insert and delete the same key in fresh tables (tombstones must not break lookups)
const churnKey = new Key(-2);
const live: WeakMap<Key, number>[] = [];
for (let r = 0; r < 300; r++) {
  const m = new WeakMap<Key, number>();
  m.set(churnKey, r);
  if (r % 2 === 0) m.delete(churnKey);
  else live.push(m);
}
let churnOk = 0;
for (let i = 0; i < live.length; i++) if (live[i]!.get(churnKey) === i * 2 + 1) churnOk++;
console.log("churn", live.length, churnOk);

// many keys in one table
const big = new WeakMap<Key, number>();
const many: Key[] = [];
for (let i = 0; i < 5000; i++) {
  const k = new Key(i);
  many.push(k);
  big.set(k, i * i);
}
let bigSum = 0;
for (let i = 0; i < 5000; i += 7) bigSum += big.get(many[i]!)!;
for (let i = 0; i < 5000; i += 2) big.delete(many[i]!);
let bigHas = 0;
for (let i = 0; i < 5000; i++) if (big.has(many[i]!)) bigHas++;
console.log("big", bigSum, bigHas);

// WeakSets past the switch point, mixed with WeakMaps on the same key
const sets: WeakSet<Key>[] = [];
for (let i = 0; i < 20; i++) {
  const s = new WeakSet<Key>();
  if (i % 4 !== 0) s.add(hub);
  sets.push(s);
}
let inSets = "";
for (let i = 0; i < 20; i++) inSets += sets[i]!.has(hub) ? "1" : "0";
console.log(inSets, tables[1]!.get(hub), tables[0]!.get(hub));
