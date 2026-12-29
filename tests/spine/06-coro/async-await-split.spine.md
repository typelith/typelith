# Coroutine: `async/await` State-Machine Frame Splitting

```ts
// @proves: m1-corosplit splits async functions across await suspension points and lowers them without dynamic eval or unhandled suspension ops in final LL.
// @fn: fetchAdd
// @mir-require: closure.make @"demo:main.ts#fetchAdd@step"
// @mir-require: __rt_asyncStart

async function step(v: number): Promise<number> {
  return v + 1;
}

export async function fetchAdd(x: number): Promise<number> {
  const a = await step(x);
  const b = await step(a);
  return a + b;
}
```
