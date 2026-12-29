// @isolate: The fresh heap and job boundary determine when the target is collected.
// @deviation: R7 — WeakRef: when a target is collected is not specified. Here an object is released when its last reference goes away (at the end of the job at the latest; KeepDuringJob holds a deref'ed target until then); V8 collects much later or never in a short program, so this test compares against .expected.
//
// The strong references are entries of the global map `held` (set / delete are real stores); the targets are made in
// helper functions so that no local variable of main() refers to one: whether a local that is never read again still
// holds its object is up to the compiler (as in any JS engine).
class Box {
  self: WeakRef<Box> | null = null;
  inner: Box | null = null;
  constructor(public name: string) {}
}

const held = new Map<string, unknown>();

function tick(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

// a reference to a new Box that nothing holds
function fresh(name: string): WeakRef<Box> {
  return new WeakRef(new Box(name));
}

// a reference to a new Box held under `key`
function make(key: string, name: string): WeakRef<Box> {
  const b = new Box(name);
  held.set(key, b);
  return new WeakRef(b);
}

function state(w: WeakRef<Box>): string {
  const b = w.deref();
  return b === undefined ? "gone" : b.name;
}

function live(refs: WeakRef<Box>[]): number {
  let n = 0;
  for (const w of refs) if (w.deref() !== undefined) n++;
  return n;
}

async function main(): Promise<void> {
  // 1. a temporary: the job that made the reference still sees it (the constructor keeps it), microtasks included
  const w1 = fresh("temp");
  console.log("1 same job:", state(w1));
  await Promise.resolve();
  console.log("1 after a microtask:", state(w1));
  await tick();
  console.log("1 after a task:", state(w1), w1.deref());

  const untouched = fresh("untouched");
  await tick();
  console.log("1 untouched:", state(untouched));

  // 2. a strong reference keeps it over tasks; after dropping it, a deref in the same job still succeeds
  const w2 = make("strong", "strong");
  await tick();
  await tick();
  console.log("2 held:", state(w2));
  held.delete("strong");
  console.log("2 dropped, same job:", state(w2), state(w2));
  await Promise.resolve();
  console.log("2 dropped, after a microtask:", state(w2));
  await tick();
  console.log("2 after a task:", state(w2));

  // 3. dropped in a job that never looked at it; and looked at in every job while held
  const w3 = make("quiet", "quiet");
  await tick();
  held.delete("quiet");
  await tick();
  console.log("3:", state(w3));
  const w3b = make("busy", "busy");
  let seen = "";
  for (let i = 0; i < 4; i++) {
    await tick();
    seen += state(w3b) + " ";
    if (i === 1) held.delete("busy");
  }
  console.log("3 busy:", seen);

  // 4. heap holders: array element, map value, object field, closure
  const list: Box[] = [];
  const map = new Map<string, Box>();
  const outer = new Box("outer");
  const closures: (() => string)[] = [];
  held.set("list", list);
  held.set("map", map);
  held.set("outer", outer);
  held.set("closures", closures);
  const w4 = ((): WeakRef<Box>[] => {
    const a = new Box("in-array");
    const m = new Box("in-map");
    const f = new Box("in-field");
    const c = new Box("captured");
    list.push(a);
    map.set("k", m);
    outer.inner = f;
    closures.push(() => c.name);
    return [new WeakRef(a), new WeakRef(m), new WeakRef(f), new WeakRef(c)];
  })();
  await tick();
  console.log("4 held:", w4.map(state).join(" "), closures[0]!());
  await tick();
  list.pop();
  map.delete("k");
  outer.inner = null;
  closures.pop();
  await tick();
  console.log("4 released:", w4.map(state).join(" "));

  // 5. two references to one target; a reference that dies before its target; a target holding a reference to itself
  const w5 = ((): WeakRef<Box>[] => {
    const two = new Box("two");
    held.set("two", two);
    two.self = new WeakRef(two);
    const tmp = new WeakRef(two);
    console.log("5:", tmp.deref() === two, two.self.deref() === two, tmp !== two.self);
    return [new WeakRef(two), new WeakRef(two)];
  })();
  await tick();
  console.log("5 held:", w5.map(state).join(" "), state((held.get("two") as Box).self!));
  await tick();
  held.delete("two");
  await tick();
  console.log("5 released:", w5.map(state).join(" "));

  // 6. released storage is reused by new objects: the old reference stays empty, new references see the new objects
  const wOld = fresh("old");
  await tick();
  const news: Box[] = [];
  const newRefs: WeakRef<Box>[] = [];
  for (let i = 0; i < 200; i++) {
    const b = new Box("new" + i);
    news.push(b);
    newRefs.push(new WeakRef(b));
  }
  let okNew = 0;
  for (let i = 0; i < 200; i++) if (newRefs[i]!.deref() === news[i]) okNew++;
  console.log("6:", state(wOld), okNew, news.length);

  // 7. a target that is also a WeakMap key and a WeakSet member; a WeakRef as a WeakMap key
  const wm = new WeakMap<object, string>();
  const ws = new WeakSet<object>();
  const wKey = ((): WeakRef<Box> => {
    const key = new Box("key");
    held.set("key", key);
    wm.set(key, "value");
    ws.add(key);
    return new WeakRef(key);
  })();
  wm.set(wKey, "on the ref");
  await tick();
  console.log("7 held:", state(wKey), wm.get(held.get("key") as Box), ws.has(held.get("key") as Box), wm.get(wKey));
  await tick();
  held.delete("key");
  await tick();
  console.log("7 released:", state(wKey), wm.get(wKey));

  // 8. large targets (their own allocation), arrays and functions
  const wBig = ((): WeakRef<number[]> => {
    const big: number[] = [];
    for (let i = 0; i < 5000; i++) big.push(i);
    held.set("big", big);
    return new WeakRef(big);
  })();
  const wFn = ((): WeakRef<(x: number) => number> => {
    const fn = ((k: number) => (x: number): number => x + k)(7);
    held.set("fn", fn);
    return new WeakRef(fn);
  })();
  await tick();
  console.log("8 held:", wBig.deref()?.length, wBig.deref()?.[4999], wFn.deref()?.(1));
  await tick();
  held.delete("big");
  held.delete("fn");
  await tick();
  console.log("8 released:", wBig.deref(), wFn.deref());

  // 9. releasing an object releases what only it held
  const chainRefs = ((): WeakRef<Box>[] => {
    const head = new Box("c0");
    held.set("chain", head);
    const refs = [new WeakRef(head)];
    let tail = head;
    for (let i = 1; i < 50; i++) {
      const n = new Box("c" + i);
      tail.inner = n;
      tail = n;
      refs.push(new WeakRef(n));
    }
    return refs;
  })();
  await tick();
  console.log("9 held:", live(chainRefs));
  await tick();
  held.delete("chain");
  await tick();
  console.log("9 released:", live(chainRefs));

  // 10. many targets, every third kept: the table grows, entries are removed in between, the survivors are intact
  const keep: Box[] = [];
  held.set("keep", keep);
  const refs: WeakRef<Box>[] = [];
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < 1000; i++) {
      const b = new Box("r" + round + "." + i);
      if (i % 3 === 0) keep.push(b);
      refs.push(new WeakRef(b));
    }
    await tick();
  }
  let alive = 0;
  let wrong = 0;
  let k = 0;
  for (let j = 0; j < refs.length; j++) {
    const b = refs[j]!.deref();
    const kept = (j % 1000) % 3 === 0;
    if (b !== undefined) alive++;
    if (kept) {
      if (b === undefined || b !== keep[k] || b.name !== "r" + Math.floor(j / 1000) + "." + (j % 1000)) wrong++;
      k++;
    } else if (b !== undefined) wrong++;
  }
  console.log("10:", refs.length, alive, keep.length, wrong);
  await tick();
  keep.length = 0;
  await tick();
  console.log("10 released:", live(refs), held.size);
}
main();
