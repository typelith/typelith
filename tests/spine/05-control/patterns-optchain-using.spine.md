# Control & Desugaring: Nested Destructuring, Object Rest, Optional Chain & Using

```ts
// @proves: t4-patterns + t4-ops-chain + t4-loops desugar nested destructuring with object rest, nullish-coalescing assignment on optional chains, for..in, and explicit resource management (using).
// @hir-forbid: TK_OPT_PROP
// @hir-forbid: TK_OPT_CHAIN
// @hir-forbid: TK_PAT_OBJECT
// @hir-forbid: TK_FOR_IN
// @hir-require: HK_LOOP

class Handle {
  closed = false;
  constructor(public id: number) {}
  [Symbol.dispose](): void { this.closed = true; }
}

export function processInput(
  raw: { head?: { count?: number }; a: number; b: number; tag: string },
  dict: Record<string, number>,
): number {
  using h = new Handle(raw.a);
  const { a = 1, ...rest } = raw;
  if (raw.head !== undefined) {
    raw.head.count ??= a + rest.b;
  }
  let sum = h.id + (raw.head?.count ?? 0);
  for (const k in dict) {
    sum += dict[k] ?? 0;
  }
  return sum;
}
```
