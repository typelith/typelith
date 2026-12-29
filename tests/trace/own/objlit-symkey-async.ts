// Async iterator and dispose protocols on object literals whose symbol-keyed members use `this`
// (the @lapisui/device feed shape: an AsyncIterableIterator literal, then { close, [Symbol.asyncDispose]: close, ... }).
type Feed<T> = AsyncIterable<T> & AsyncDisposable & { close(): Promise<void> };

function latest(values: number[]): Feed<number> {
  let closed = false;
  let i = 0;
  async function close(): Promise<void> {
    closed = true;
    console.log("close");
  }
  const iterator: AsyncIterableIterator<number> = {
    [Symbol.asyncIterator]() { return this; },
    async next() {
      if (closed || i >= values.length) return { done: true, value: undefined };
      return { done: false, value: values[i++]! };
    },
    async return() {
      await close();
      return { done: true, value: undefined };
    },
  };
  return { close, [Symbol.asyncDispose]: close, [Symbol.asyncIterator]: () => iterator };
}

for await (const v of latest([1, 2, 3])) console.log("v", v);
for await (const v of latest([7, 8, 9])) { console.log("w", v); if (v === 8) break; }
{
  await using f = latest([5]);
  for await (const v of f) console.log("u", v);
}

// async generator method keyed by Symbol.asyncIterator using `this`, and a getter
const src = {
  base: 10,
  get doubled(): number { return this.base * 2; },
  async *[Symbol.asyncIterator](): AsyncGenerator<number> {
    yield this.base;
    await null;
    yield this.doubled;
  },
};
const got: number[] = [];
for await (const v of src) got.push(v);
console.log(got.join(","));

// sync dispose with `this` and a getter, inside a block and a function
const trail: string[] = [];
function resource(name: string) {
  let uses = 0;
  return {
    name,
    get uses(): number { return uses; },
    touch(): void { uses++; },
    [Symbol.dispose](): void { trail.push("dispose " + this.name + " after " + this.uses); },
  };
}
{
  using a = resource("a");
  using b = resource("b");
  a.touch(); b.touch(); b.touch();
  trail.push("body");
}
console.log(trail.join("; "));

// async dispose with `this` and a nested closure that runs after an await
async function scoped(): Promise<void> {
  await using h = {
    id: 3,
    async [Symbol.asyncDispose](): Promise<void> {
      const report = (): string => "adispose " + this.id;
      await Promise.resolve();
      console.log(report());
    },
  };
  console.log("in scoped", h.id);
}
await scoped();

// a throwing dispose is reported as the thrown error
try {
  using t = { tag: "t", [Symbol.dispose](): void { throw new Error("boom " + this.tag); } };
  console.log("before", t.tag);
} catch (e) {
  console.log("caught", (e as Error).message);
}
