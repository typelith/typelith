// @deviation: #1 — Explicit casts are checked before the value is used; Node erases them.
class Box { constructor(public v: number) {} }
function show(what: string, f: () => unknown): void {
  try {
    console.log(what, "ok", f());
  } catch (e) {
    if (e instanceof TypeError) console.log(what, "TypeError:", e.message);
    else if (e instanceof Error) console.log(what, "threw", e.name, e.message);
    else console.log(what, "threw", e);
  }
}

const prims: unknown[] = [1, -0, NaN, "s", "", true, false, null, undefined];
const wm = new WeakMap<object, number>();
const ws = new WeakSet<object>();
for (const p of prims) {
  try {
  const k = p as object;
  show("set " + String(p), () => wm.set(k, 1));
  show("add " + String(p), () => ws.add(k));
  show("getOrInsert " + String(p), () => wm.getOrInsert(k, 1));
  show("getOrInsertComputed " + String(p), () => wm.getOrInsertComputed(k, () => 1));
  console.log("lookups", wm.get(k), wm.has(k), wm.delete(k), ws.has(k), ws.delete(k));
  } catch (e) { console.log("cast", String(p), e instanceof TypeError); }
}

// new WeakMap(iterable) / new WeakSet(iterable) with a non-iterable argument
show("new WeakMap(1)", () => new WeakMap<object, number>(1 as unknown as Iterable<[object, number]>));
show("new WeakSet(true)", () => new WeakSet<object>(true as unknown as Iterable<object>));
