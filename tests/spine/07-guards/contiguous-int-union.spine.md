# Type Guards & Soundness: Contiguous Integer Literal Union Runtime Check

```ts
// @proves: m5-type-check lowers runtime OP_CONVERT_CHECK on a contiguous integer literal union (10..15) into an inline numeric range check without calling lithrt_value_strict_equals.
// @fn: asSmallCode
// @verify-full: true
// @mir-require: convert.check v0, 
// @ll-require: /icmp ule i32 %t\d+, 5/
// @ll-forbid: lithrt_value_strict_equals

type Code = 10 | 11 | 12 | 13 | 14 | 15;

export function asSmallCode(x: unknown): Code {
  return x as Code;
}
```
