// @deviation: #47 — The type guard's message covers the builtin's in dev.
// @isolate: Check WeakRef with a fresh heap and job state.
// WeakRef / FinalizationRegistry, the part whose output does not depend on when objects are collected (so it
// is compared with Node): construction, deref within the job that made or saw the target (KeepDuringJob), targets of
// every object kind, the TypeErrors, register / unregister results, display. Every registered target either stays
// alive to the end or is unregistered before it is dropped, and the cleanup callbacks print nothing.
class Box {
  constructor(public name: string) {}
}

function show(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, e instanceof TypeError ? "TypeError" : "other", (e as Error).message);
  }
}

const a = new Box("a");
const wa = new WeakRef(a);
console.log(wa.deref() === a, wa.deref()?.name, wa instanceof WeakRef);
console.log(wa, String(wa), typeof wa, JSON.stringify(Object.keys(wa).length >= 0));

// several references to one object; a reference to a reference
const wa2 = new WeakRef(a);
const ww = new WeakRef(wa);
console.log(wa2 !== wa, wa2.deref() === wa.deref(), ww.deref() === wa, ww.deref()?.deref()?.name);

// object kinds
const arr = [1, 2, 3];
const fn = (x: number): number => x + 1;
const lit = { k: "v" };
const map = new Map<string, number>([["m", 1]]);
const wArr = new WeakRef(arr);
const wFn = new WeakRef(fn);
const wLit = new WeakRef(lit);
const wMap = new WeakRef(map);
console.log(wArr.deref()?.length, wFn.deref()?.(41), wLit.deref()?.k, wMap.deref()?.get("m"));

// KeepDuringJob: the only strong reference goes away, the job still sees the object — also across microtasks
function fresh(name: string): WeakRef<Box> {
  return new WeakRef(new Box(name));
}
const wf = fresh("fresh");
console.log(wf.deref()?.name, wf.deref() === wf.deref());
let dropped: Box | null = new Box("dropped");
const wd = new WeakRef(dropped);
dropped = null;
console.log(wd.deref()?.name);

// not objects
show("number", () => new WeakRef(1 as unknown as object));
show("string", () => new WeakRef("s" as unknown as object));
show("null", () => new WeakRef(null as unknown as object));
show("undefined", () => new WeakRef(undefined as unknown as object));
show("boolean", () => new WeakRef(true as unknown as object));

// subclass
class NamedRef<T extends object> extends WeakRef<T> {
  constructor(target: T, public label: string) {
    super(target);
  }
}
const nr = new NamedRef(a, "label");
console.log(nr.label, nr.deref()?.name, nr instanceof WeakRef);

// FinalizationRegistry: the cleanup callbacks are silent
let cleaned = 0;
const reg = new FinalizationRegistry<string>((held) => {
  cleaned += held.length;
});
console.log(reg, String(reg), reg instanceof FinalizationRegistry);
const token = new Box("token");
console.log(reg.register(a, "held-a"), reg.register(a, "held-a2", token), reg.register(arr, "held-arr", token));
console.log(reg.unregister(token), reg.unregister(token), reg.unregister(a), reg.unregister(new Box("never")));
reg.register(a, "self-token", a);
console.log(reg.unregister(a), reg.unregister(a));
// held value may be anything but the target
reg.register(lit, lit.k);
const regAny = new FinalizationRegistry<unknown>(() => {});
regAny.register(lit, undefined);
show("held === target", () => regAny.register(a, a));
show("held === token", () => regAny.register(a, token, token));
console.log(regAny.unregister(token));
show("target number", () => reg.register(1 as unknown as object, "x"));
show("target string", () => reg.register("s" as unknown as object, "x"));
show("token number", () => reg.register(a, "x", 1 as unknown as object));
show("token string", () => reg.register(a, "x", "tok" as unknown as object));
show("token null", () => reg.register(a, "x", null as unknown as object));
show("token undefined", () => reg.register(a, "x", undefined));
show("unregister number", () => reg.unregister(1 as unknown as object));
show("unregister undefined", () => reg.unregister(undefined as unknown as object));
// a type lie: a TypeError either way (ours comes from the checked cast, with its own message)
try {
  new FinalizationRegistry(1 as unknown as (h: string) => void);
} catch (e) {
  console.log("cleanup not callable", e instanceof TypeError);
}
// a temporary that is registered and unregistered before it goes away
function temp(): boolean {
  const t = new Box("temp");
  reg.register(t, "temp", t);
  return reg.unregister(t);
}
console.log(temp());

async function main(): Promise<void> {
  const w = fresh("async");
  await Promise.resolve();
  await null;
  // still the same job (task): microtasks do not end it
  console.log("after microtasks:", w.deref()?.name, wf.deref()?.name, wd.deref()?.name);
  console.log(wa.deref() === a, wArr.deref() === arr, wLit.deref() === lit, wMap.deref() === map, wFn.deref() === fn);
  console.log("cleaned", cleaned);
}
main();
