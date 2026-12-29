# Numeric: `i32` Hot Loop Narrowing & Machine Intrinsics

```ts
// @proves: M3 narrow-int lowers bounded integer bitwise/Math.imul/Math.clz32 hot loops to unboxed i32 machine ops with zero runtime calls.
// @fn: hot
// @mir-require: /^b1\(v\d+: int i64, v\d+: int i64\):/m
// @ll-require: mul i32
// @ll-require: llvm.ctlz.i32
// @ll-forbid: @lithrt_math_
// @ll-forbid: @lithrt_value_
// @ll-forbid: /call [^\n]*@"lithfn_/

export function hot(n: number): number {
  let h = 1;
  for (let i = 0; i < n; i++) {
    h = Math.imul(h ^ i, 31) + Math.clz32(h);
  }
  return h;
}
```
