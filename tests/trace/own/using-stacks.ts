// DisposableStack / AsyncDisposableStack: use / adopt / defer / move / dispose / disposed,
// [Symbol.dispose] / [Symbol.asyncDispose], the checks on a disposed stack, and SuppressedError chains.
// @deviation: #1 — Checks `5 as Disposable` before use(), so the guard reports a declared-type TypeError.

const log: string[] = [];
function flush(title: string): void {
  console.log(title + ": " + log.join(", "));
  log.length = 0;
}
function describe(e: unknown): string {
  if (e instanceof SuppressedError) return "Suppressed(" + describe(e.error) + " over " + describe(e.suppressed) + ")";
  if (e instanceof Error) return e.name + ":" + e.message;
  return String(e);
}
function res(name: string, fail = false): Disposable {
  return { [Symbol.dispose](): void { log.push("dispose " + name); if (fail) throw new Error("d-" + name); } };
}

// DisposableStack
const s = new DisposableStack();
log.push("disposed " + s.disposed);
const r1 = res("r1");
log.push("use returns same " + (s.use(r1) === r1));
s.use(null);
s.use(undefined);
log.push("adopt " + s.adopt(42, (v: number) => { log.push("adopted " + v); }));
s.defer(() => { log.push("deferred"); });
s.dispose();
log.push("disposed " + s.disposed);
s.dispose(); // a second dispose does nothing
flush("stack");

// errors on a disposed stack, bad arguments
for (const f of [
  (): void => { s.use(res("late")); },
  (): void => { s.defer(() => {}); },
  (): void => { s.adopt(1, () => {}); },
  (): void => { s.move(); },
]) {
  try { f(); } catch (e) { log.push(describe(e)); }
}
const fresh = new DisposableStack();
try { fresh.use(5 as unknown as Disposable); } catch (e) { log.push(describe(e)); }
try { fresh.use({} as unknown as Disposable); } catch (e) { log.push(describe(e)); }
flush("checks");

// move
const a = new DisposableStack();
a.defer(() => { log.push("moved resource"); });
const b = a.move();
log.push("a " + a.disposed + " b " + b.disposed);
a.dispose();
log.push("after a");
b.dispose();
flush("move");

// errors while disposing: LIFO, SuppressedError chain
const e = new DisposableStack();
e.use(res("first", true));
e.defer(() => { throw new Error("second"); });
e.use(res("third"));
try { e.dispose(); } catch (err) { log.push(describe(err)); }
flush("errors");

// a stack is itself Disposable
{
  using st = new DisposableStack();
  st.defer(() => { log.push("block exit"); });
  st.use(res("in block"));
  log.push("body");
}
function moveOut(): DisposableStack {
  using st = new DisposableStack();
  st.defer(() => { log.push("kept"); });
  return st.move();
}
const kept = moveOut();
log.push("returned");
kept[Symbol.dispose]();
flush("using a stack");

// AsyncDisposableStack
const tlog: string[] = [];
function ticks(n: number): Promise<void> {
  let p = Promise.resolve();
  for (let i = 1; i <= n; i++) {
    const k = i;
    p = p.then(() => { log.push("t" + k); });
  }
  return p;
}
const as = new AsyncDisposableStack();
log.push("disposed " + as.disposed);
as.use({ async [Symbol.asyncDispose](): Promise<void> { log.push("async use"); } });
as.use(res("sync use"));
as.use(null);
as.adopt("v", async (v: string) => { log.push("adopt " + v); });
as.defer(() => { log.push("defer sync"); });
as.defer(async () => { log.push("defer async"); });
const done = as.disposeAsync();
await ticks(10);
await done;
log.push("disposed " + as.disposed);
await as.disposeAsync();
flush("async stack");

const as2 = new AsyncDisposableStack();
as2.defer(async () => { throw new Error("x1"); });
as2.defer(() => { throw new Error("x2"); });
as2.use(res("ok"));
try { await as2.disposeAsync(); } catch (err) { log.push(describe(err)); }
try { as2.use(null); } catch (err) { log.push(describe(err)); }
const as3 = new AsyncDisposableStack();
as3.defer(() => { log.push("moved async"); });
const as4 = as3.move();
log.push("as3 " + as3.disposed);
await as4[Symbol.asyncDispose]();
const as5 = new AsyncDisposableStack();
as5.use(null);
const d5 = as5.disposeAsync();
await ticks(3);
await d5;
log.push("null only");
{
  await using st = new AsyncDisposableStack();
  st.defer(() => { log.push("await using stack"); });
}
flush("async stack 2");
console.log(tlog.length);
