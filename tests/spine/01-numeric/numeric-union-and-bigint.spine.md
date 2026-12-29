# Numeric & Representation: Numeric Union, Math Intrinsics & BigInt

```ts
// @proves: t4-numeric-union + m3-gvn-fold + m4-legalize-rep lower Math.imul/clz32 to scalar i32 intrinsics and keep bigint arithmetic separate from NaN-boxed dynamic dispatch.
// @fn: bitMix
// @mir-require: intrinsic i32.mul
// @mir-require: intrinsic i32.clz
// @ll-require: mul i32
// @ll-require: llvm.ctlz.i32
// @ll-forbid: @lithrt_value_

export function bitMix(a: number, b: number): number {
  const prod = Math.imul(a | 0, b | 0);
  return (prod ^ Math.clz32(a | 1)) | 0;
}

export function bigStep(x: bigint, tag: number | bigint): bigint {
  const extra = typeof tag === "bigint" ? tag : BigInt(tag | 0);
  return (x << 2n) + extra;
}
```
