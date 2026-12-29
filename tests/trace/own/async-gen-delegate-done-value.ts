// The finished generator result { value: undefined, done: true } has static type IteratorResult<number, number>, where value is declared number.
// When the read site only uses it as unknown (argument of console.log / String), release must not read it through the typed selector for number (that would throw
// "value is not a number" in the dispatch thunk): it yields undefined like dev and Node. The program has other shapes with a value key (the __Iter.entry =
// { key, value } of the Rust runtime iter.ts and so on), so the read site goes through dispatch rather than a guard chain.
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
  console.log(r2.done, r2.value);
  console.log(String(r2.value));
  const after = await g.next();
  console.log(after.done, after.value);
}

function* sync(): Generator<number, number, unknown> {
  yield 1;
  return 2;
}

function syncDone(): void {
  const g = sync();
  console.log(g.next().value, g.next().value);
  const r = g.next();
  console.log(r.done, r.value);
  console.log(String(r.value));
}

function mapEntries(): void {
  const m = new Map<string, number>([["a", 1]]);
  for (const [k, v] of m) console.log(k, v);
}

await delegated();
syncDone();
mapEntries();
