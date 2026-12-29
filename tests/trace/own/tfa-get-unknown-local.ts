// The finished generator result { value: undefined, done: true } has static type IteratorResult<T, TReturn>, with value declared T.
// When the read site stores it into an unknown local (const v: unknown = r.value), release TFA must not narrow ⊤ to number /
// string / boolean / a class reference by the static type of the read site (that would let the variant representation turn the local into the narrow type and the read site use a typed selector, throwing "value is not a number" /
// "invalid cast"): it yields undefined like dev and Node. own/async-gen-delegate-done-value is the case that only hands it to console.log.
class Foo {
  n: number;
  constructor(n: number) {
    this.n = n;
  }
}

async function* inner(gate: Promise<void>): AsyncGenerator<number, number, unknown> {
  try { yield 3; } finally {
    await gate;
  }
  return 5;
}
async function* outer(gate: Promise<void>): AsyncGenerator<number, number, unknown> {
  const result = yield* inner(gate);
  return result + 100;
}

async function delegated(): Promise<void> {
  const gate = Promise.withResolvers<void>();
  const g = outer(gate.promise);
  console.log((await g.next()).value);
  const current = g.return(11);
  const next = g.next();
  gate.resolve();
  const r1 = await current;
  console.log(r1.done, r1.value);
  const r2 = await next;
  const v: unknown = r2.value;
  console.log(r2.done, v, typeof v);
}

async function* gf(): AsyncGenerator<Foo, Foo, unknown> {
  yield new Foo(1);
  return new Foo(2);
}
async function* gs(): AsyncGenerator<string, string, unknown> {
  yield "s";
  return "t";
}
async function* gb(): AsyncGenerator<boolean, boolean, unknown> {
  yield true;
  return false;
}

async function kinds(): Promise<void> {
  const f = gf();
  console.log((await f.next()).value.n);
  console.log((await f.next()).value.n);
  const rf = await f.next();
  const vf: unknown = rf.value;
  console.log(rf.done, vf, typeof vf);
  const s = gs();
  await s.next();
  await s.next();
  const rs = await s.next();
  const vs: unknown = rs.value;
  console.log(rs.done, vs, typeof vs);
  const b = gb();
  await b.next();
  await b.next();
  const rb = await b.next();
  const vb: unknown = rb.value;
  console.log(rb.done, vb, typeof vb);
}

function* sync(): Generator<number, number, unknown> {
  yield 1;
  return 2;
}

function syncDone(): void {
  const g = sync();
  console.log(g.next().value, g.next().value);
  const r = g.next();
  const w: unknown = r.value;
  console.log(r.done, w, typeof w);
}

// the program has other shapes with a value key (the __Iter.entry = { key, value } of the Rust runtime iter.ts and so on), so the read site goes through dispatch rather than a guard chain
function mapEntries(): void {
  const m = new Map<string, number>([["a", 1]]);
  for (const [k, v] of m) console.log(k, v);
}

await delegated();
await kinds();
syncDone();
mapEntries();
