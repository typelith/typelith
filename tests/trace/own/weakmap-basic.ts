// WeakMap / WeakSet basics: get / set / has / delete, chaining, object kinds as keys (class
// instances, literals, arrays, closures, collections), one key in several tables, delete then
// look up again, upsert, display, String / JSON / Object.keys.
class Node2 {
  constructor(public name: string) {}
}
const a = new Node2("a");
const b = new Node2("b");
const lit = { x: 1 };
const arr = [1, 2, 3];
const fn = (): number => 1;
const inner = new Map<string, number>();

const wm = new WeakMap<object, string>();
console.log(wm.set(a, "A") === wm);
wm.set(b, "B").set(lit, "lit").set(arr, "arr").set(fn, "fn").set(inner, "map").set(wm, "self");
console.log(wm.get(a), wm.get(b), wm.get(lit), wm.get(arr), wm.get(fn), wm.get(inner), wm.get(wm));
console.log(wm.get(new Node2("a")), wm.get({ x: 1 }), wm.get([1, 2, 3]), wm.has(a), wm.has({}));
wm.set(a, "A2");
console.log(wm.get(a));

// delete, then look up and re-insert
console.log(wm.delete(a), wm.delete(a), wm.has(a), wm.get(a));
wm.set(a, "A3");
console.log(wm.has(a), wm.get(a));

// one key in several tables: entries are independent
const t1 = new WeakMap<Node2, number>();
const t2 = new WeakMap<Node2, number>();
const t3 = new WeakMap<Node2, number>();
t1.set(a, 1);
t2.set(a, 2);
t3.set(a, 3);
t2.set(b, 20);
console.log(t1.get(a), t2.get(a), t3.get(a), t1.get(b), t2.get(b), t3.get(b));
t2.delete(a);
console.log(t1.get(a), t2.get(a), t3.get(a), t2.has(a), t1.has(a), t3.has(a));
t1.delete(a);
t3.delete(a);
t2.set(a, 22);
console.log(t1.get(a), t2.get(a), t3.get(a));

// values of every kind, including undefined and numbers
const vals = new WeakMap<object, unknown>();
vals.set(a, undefined).set(b, 0).set(lit, null).set(arr, -0).set(fn, [1, "x"]);
console.log(vals.has(a), vals.get(a), vals.get(b), vals.get(lit), Object.is(vals.get(arr), -0), vals.get(fn));

// upsert (ES2026)
const up = new WeakMap<Node2, number>();
console.log(up.getOrInsert(a, 1), up.getOrInsert(a, 2), up.get(a));
let calls = 0;
console.log(up.getOrInsertComputed(b, (k) => { calls++; return k.name.length * 10; }), up.getOrInsertComputed(b, () => { calls++; return -1; }), calls);
// the callback may write the same key; its result wins
const c = new Node2("c");
console.log(up.getOrInsertComputed(c, (k) => { up.set(k, 99); return 7; }), up.get(c));

// WeakSet
const ws = new WeakSet<object>();
console.log(ws.add(a) === ws, ws.has(a), ws.has(b));
ws.add(a).add(arr).add(fn);
console.log(ws.has(arr), ws.has(fn), ws.has([1, 2, 3]), ws.delete(arr), ws.delete(arr), ws.has(arr));
// a WeakSet and a WeakMap share the key's entries without interfering
console.log(wm.get(fn), ws.has(fn), wm.delete(fn), ws.has(fn), wm.has(fn));

// constructors from iterables
const fromArr = new WeakMap<Node2, string>([[a, "x"], [b, "y"], [a, "z"]]);
console.log(fromArr.get(a), fromArr.get(b));
const fromMap = new WeakMap<Node2, number>(new Map<Node2, number>([[a, 1], [b, 2]]));
console.log(fromMap.get(a), fromMap.get(b));
const wsFrom = new WeakSet<Node2>(new Set<Node2>([a, b]));
console.log(wsFrom.has(a), wsFrom.has(b), wsFrom.has(c));
console.log(new WeakMap<object, number>(null).has(a), new WeakSet<object>(undefined).has(a));
function* gen(): Generator<Node2> {
  yield a;
  yield c;
}
const wsGen = new WeakSet<Node2>(gen());
console.log(wsGen.has(a), wsGen.has(b), wsGen.has(c));

// display and conversions (like Node)
console.log(wm, ws);
console.log([wm, ws], { m: wm, s: { t: ws } }, { a: { b: { c: wm, d: ws } } });
console.log(new Map<string, unknown>([["w", wm]]), new Set<unknown>([ws]));
console.log(String(wm), `${ws}`, JSON.stringify({ w: wm, s: ws }), Object.keys(wm).length, typeof wm);
console.log(wm instanceof WeakMap, ws instanceof WeakSet, (wm as unknown) instanceof Map);

// Initializing weak-key metadata must preserve lookups in existing strong tables,
// including when the same two objects acquire their metadata in opposite orders.
const strongFirst = new Node2("same");
const weakFirst = new Node2("same");
const strong = new Map<Node2, number>();
const members = new Set<Node2>();
strong.set(strongFirst, 1);
members.add(strongFirst);
wm.set(strongFirst, "strong first");
wm.set(weakFirst, "weak first");
strong.set(weakFirst, 2);
wm.delete(strongFirst);
wm.set(strongFirst, "again");
console.log(strong.get(strongFirst), strong.get(weakFirst), members.has(strongFirst), members.has(weakFirst));
console.log(wm.get(strongFirst), wm.get(weakFirst));
