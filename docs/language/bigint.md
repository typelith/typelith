# BigInt

This document describes what `bigint` does in Typelith and how it is represented, lowered and implemented. It is for programmers who use it and for contributors to lowering, the emitter and the runtime.

## Behaviour

- Precision is arbitrary. `typeof` gives `"bigint"`.
- Mixing `bigint` and `number` in arithmetic is a type error. Comparison between them is allowed.
- A result longer than `BIGINT_MAX_BITS` (2^30 bits) throws `RangeError`.
- Division or remainder by zero throws `RangeError: Division by zero`. A negative exponent throws `RangeError`.
- Equality, hashing and truthiness are by value, so equal values are one key in a `Map` or `Set`.
- `JSON.stringify` of a bigint throws. Converting a bigint with `ToNumber` throws; use `Number(x)`.
- `BigInt(x)` throws `RangeError` for a number that is not an integer and `SyntaxError` for invalid text.

## Library

| Available | Notes |
|---|---|
| `BigInt()` | from bigint, boolean, number or string |
| `BigInt.asIntN`, `BigInt.asUintN` | `bits` is converted with `ToIndex` |
| `toString(radix)` | radix 2 to 36, otherwise `RangeError` |
| `valueOf` | |
| `DataView` `getBigInt64`, `getBigUint64`, `setBigInt64`, `setBigUint64` | |

`toLocaleString` is not declared. `BigInt64Array` and `BigUint64Array` are not implemented, so there are no 64-bit atomics.

## Representation

A bigint is a boxed `Value` that points to an immutable heap object.

```
BigIntObject (type id TYPE_BIGINT)
  +0   header
  +8   sign: u32      0 or 1
  +12  length: u32    number of limbs
  +16  limbs: [u64]   base 2^64, least significant first
```

- The form is sign and magnitude. There are no high zero limbs. Zero has length 0 and is not negative.
- The object holds no references, so the collector treats it as a leaf.
- The layout is defined in `crates/lith-abi`.

There is no unboxed integer representation for bigint. Every operation goes through the runtime, and every result is a new allocation.

## The register pair

Runtime entries exchange operands and results as two words, `(lo, hi)`:

| Value | `lo` | `hi` |
|---|---|---|
| in the range [-2^64, 2^64) | low half of the `i128` | high half of the `i128` |
| larger | object address | `BIGINT_HEAP_TAG` (1) |

The two cases cannot be confused, because the high half of an in-range `i128` is 0 or -1.

One operation in compiled code is:

```
lithrt_bigint_reg(value) -> (lo, hi)        once per operand; not a bigint: TypeError
lithrt_bigint_binary(op, a, b) -> (lo, hi)  status reports RangeError cases
lithrt_bigint_box(lo, hi) -> Value          allocates unless hi is BIGINT_HEAP_TAG
```

The result is written only when the status is OK. A borrowed operand must stay alive and unchanged during the call.

## Lowering

| Source | MIR intrinsic |
|---|---|
| literal | `big.lit` with the decimal digits; parsed each time it is evaluated |
| `+ - * / % ** & \| ^ << >>` | `big.add`, `sub`, `mul`, `div`, `rem`, `pow`, `and`, `or`, `xor`, `shl`, `sar` |
| unary `-`, `~` | `big.neg`, `big.not` |
| `< <= > >=` | `big.lt`, `le`, `gt`, `ge` |
| comparison with a number | `big.cmpNum`; a `NaN` operand makes every comparison false |
| conversions | `big.fromNumber`, `big.tryParse`, `big.toNumber`, `big.toString`, `big.asIntN`, `big.asUintN` |

Lowering is in `mir/lowering/m1-lower-hir.ts`, the intrinsic table in `hir/intrinsics/registry-defs.ts`, the emission in `emit/ir/m5-registry.ts`, and the runtime in `crates/lith-runtime/src/bigint`. The standard library side is `packages/std/src/values/bigint.ts`.

## Boundaries

- Native macros map Rust `i64` and `u64` to `bigint`, and so does the bindgen output.
- A `lith:ffi` `int64` or `uint64` parameter accepts a `bigint` or a safe-integer `number` and is range checked. Results are `bigint`.
- In the database library, the untyped API returns integers in the safe range as `number` and others as `bigint`. Generated types use `bigint` for 64-bit integer columns. See [db](../standard-library/db.md).

## Tests

`tests/trace/own/bigint-*.ts` compare behaviour with Node. `cargo test -p lith-runtime bigint` tests the arithmetic.
