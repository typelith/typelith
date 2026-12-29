// `yield*` of an async generator resumed with return(v): await v first, inner.return gets the unwrapped value; when the result of inner.return
// is done its value is not awaited again (ES2024 §15.5.5, §27.6.3.7, V8 likewise). A rejected v becomes a throw per the spec (V8 still calls next, so it is not compared here).
function show(v: unknown): string {
  return v instanceof Promise ? "a promise" : String(v);
}
class Inner {
  n = 0;
  async next(): Promise<IteratorResult<number, unknown>> {
    this.n++;
    return { done: false, value: this.n };
  }
  async return(v?: unknown): Promise<IteratorResult<number, unknown>> {
    console.log("inner.return got", show(v));
    return { done: true, value: Promise.resolve("from inner") };
  }
  async throw(e?: unknown): Promise<IteratorResult<number, unknown>> {
    console.log("inner.throw got", show(e));
    return { done: true, value: "thrown" };
  }
  [Symbol.asyncIterator](): Inner {
    return this;
  }
}
async function* outer(): AsyncGenerator<number, unknown, unknown> {
  try {
    const r = yield* new Inner();
    console.log("yield* gave", show(r));
    return r;
  } finally {
    console.log("outer finally");
  }
}
async function main(): Promise<void> {
  const g = outer();
  console.log((await g.next()).value);
  const res = await g.return(Promise.resolve(42));
  console.log("return result", show(res.value), res.done);
}
main();
