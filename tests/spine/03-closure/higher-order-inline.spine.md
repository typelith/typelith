# Closure & Inline: Small Higher-Order Callback Inlining

```ts
// @proves: M3 inlineSmall eliminates small non-escaping higher-order arrow callbacks so the hot caller contains zero closure allocation or indirect thunk calls.
// @fn: compute
// @mir-forbid: closure.
// @ll-forbid: lith_cg_call
// @ll-forbid: lithrt_gc_alloc

function applyTwice(x: number, f: (v: number) => number): number {
  return f(f(x));
}

export function compute(n: number): number {
  return applyTwice(n, (v) => v + 3);
}
```
