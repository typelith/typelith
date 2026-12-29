# Control & Desugar: Array `for..of` Desugars to Indexed Loop Without Iterator

```ts
// @proves: t4-loops lowers statically-typed array for..of into an indexed loop with zero Symbol.iterator or iterator result object allocation.
// @fn: sumAll
// @hir-require: HK_LOOP
// @hir-forbid: iterator
// @mir-require: arr.get
// @mir-forbid: call

export function sumAll(xs: readonly number[]): number {
  let total = 0;
  for (const x of xs) {
    total += x;
  }
  return total;
}
```
