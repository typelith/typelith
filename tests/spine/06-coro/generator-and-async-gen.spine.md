# Coroutines: Sync Generator Delegation (yield*) & Async Generator (for await)

```ts
// @proves: t4-iter-protocol + m1-lower-coro + m1-corosplit split sync and async generators with yield* and try/finally into state-machine @step closures using coro.load/coro.save frame slots.
// @mir-require: #innerRange@step
// @mir-require: #delegated@step
// @mir-require: #streamItems@step
// @mir-require: #drainAsync@step
// @mir-require: coro.load
// @mir-require: coro.save
// @mir-require: __rt_genStart

function* innerRange(n: number): Generator<number, void, unknown> {
  for (let i = 0; i < n; i++) yield i;
}

export function* delegated(n: number): Generator<number, void, unknown> {
  yield* innerRange(n);
  yield n * 10;
}

async function* streamItems(xs: readonly number[]): AsyncGenerator<number, void, unknown> {
  try {
    for (const x of xs) {
      await Promise.resolve();
      yield x + 1;
    }
  } finally {
    await Promise.resolve();
  }
}

export async function drainAsync(xs: readonly number[]): Promise<number> {
  let acc = 0;
  for await (const v of streamItems(xs)) acc += v;
  return acc;
}
```
