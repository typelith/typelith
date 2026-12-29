// @isolate: The cycle collection threshold depends on the live heap at startup.
// @deviation: R7 — WeakRef / FinalizationRegistry and reference cycles: a cycle that nothing reaches is not released by reference counting but by the cycle collector, which runs when the live heap has grown enough. The test grows the heap past that point once and looks afterwards; V8 collects at other times, so this test compares against .expected.
//
// Strong references are entries of the global map `held`; the cycles are made in helper functions (see
// dev-weakref-release.ts). Callbacks are logged sorted: the members of a cycle are released together.
class Node1 {
  other: Node1 | null = null;
  ref: WeakRef<Node1> | null = null;
  fn: (() => string) | null = null;
  reg: FinalizationRegistry<string> | null = null;
  constructor(public name: string) {}
}

const held = new Map<string, unknown>();
const log: string[] = [];
const reg = new FinalizationRegistry<string>((h) => {
  log.push(h);
});

function tick(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

function state(w: WeakRef<Node1>): string {
  const b = w.deref();
  return b === undefined ? "gone" : b.name;
}

// a.other = b, b.other = a; both registered
function pair(a: string, b: string, holdFirst: boolean): WeakRef<Node1>[] {
  const x = new Node1(a);
  const y = new Node1(b);
  x.other = y;
  y.other = x;
  if (holdFirst) held.set(a, x);
  reg.register(x, a);
  reg.register(y, b, x);
  return [new WeakRef(x), new WeakRef(y)];
}

async function main(): Promise<void> {
  // 1. a garbage pair; 2. a pair one member of which is held; 3. an object that refers to itself
  const w1 = pair("p1", "p2", false);
  const w2 = pair("q1", "q2", true);
  const w3 = ((): WeakRef<Node1> => {
    const s = new Node1("self");
    s.other = s;
    reg.register(s, "self");
    return new WeakRef(s);
  })();
  // 4. a cycle through a closure, with a WeakRef object inside the cycle
  const w4 = ((): WeakRef<object>[] => {
    const c = new Node1("closure-owner");
    const d = new Node1("closure-peer");
    c.fn = () => d.name;
    d.other = c;
    c.ref = new WeakRef(d);
    d.ref = new WeakRef(c);
    reg.register(c, "closure-owner");
    return [new WeakRef<object>(c), new WeakRef<object>(d), new WeakRef<object>(c.ref)];
  })();
  // 5. a registry inside the cycle it watches: it dies with its targets, no callbacks
  const w5 = ((): WeakRef<Node1> => {
    const o = new Node1("owner of a registry");
    const r = new FinalizationRegistry<string>((h) => {
      log.push("never " + h + " " + o.name);
    });
    o.reg = r;
    const p = new Node1("peer");
    o.other = p;
    p.other = o;
    r.register(p, "peer", o);
    r.register(o, "owner");
    return new WeakRef(o);
  })();
  // 6. a long ring
  const w6 = ((): WeakRef<Node1>[] => {
    const first = new Node1("ring0");
    const refs = [new WeakRef(first)];
    let last = first;
    for (let i = 1; i < 300; i++) {
      const n = new Node1("ring" + i);
      last.other = n;
      last = n;
      refs.push(new WeakRef(n));
      if (i % 100 === 0) reg.register(n, "ring" + i);
    }
    last.other = first;
    return refs;
  })();
  console.log("same job:", w1.map(state).join(" "), w2.map(state).join(" "), state(w3), w4.length, state(w5), w6.length);
  await tick();
  await tick();
  // make the collector run: the live heap passes its threshold (64 MiB); it runs between jobs
  const ballast: number[] = new Array<number>(9000000).fill(1);
  held.set("ballast", ballast);
  await tick();
  await tick();
  await tick();
  console.log("1 garbage pair:", w1.map(state).join(" "));
  console.log("2 held pair:", w2.map(state).join(" "), (held.get("q1") as Node1).other!.other === held.get("q1"));
  console.log("3 self:", state(w3));
  console.log("4 closure:", w4.map((w) => (w.deref() === undefined ? "gone" : "alive")).join(" "));
  console.log("5 registry in the cycle:", state(w5));
  let ringAlive = 0;
  for (const w of w6) if (w.deref() !== undefined) ringAlive++;
  console.log("6 ring:", ringAlive);
  console.log("callbacks:", log.slice().sort().join(", "));
  log.length = 0;
  // the held pair is broken by hand: reference counting releases it without the collector
  console.log("unregister:", reg.unregister(held.get("q1") as Node1));
  (held.get("q1") as Node1).other = null;
  held.delete("q1");
  await tick();
  await tick();
  console.log("2 released:", w2.map(state).join(" "), log.slice().sort().join(", "));
  console.log("ballast:", ballast.length, held.size);
}
main();
