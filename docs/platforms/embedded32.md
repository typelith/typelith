# 32-bit embedded targets

This document describes the 32-bit microcontroller support, aimed at Arm Cortex-M33 (`thumbv8m.main-none-eabihf`). It is for contributors to the ABI and the back end.

## What is supported

The 32-bit form exists in `lith-abi` and in code generation, for programs that allocate nothing. There is no managed runtime for 32-bit targets, and so no garbage collection, no standard library and no Lapis UI. `lith build --target` rejects 32-bit triples; the script below builds and boots a program in QEMU.

The width of a compilation comes from the manifest of the runtime archive. There is no language option.

## Numbers

On a 32-bit target an unannotated `number` is stored and computed as binary32, because Cortex-M33 has only a single-precision FPU and software double arithmetic is many times slower. This differs from JavaScript: integers above 2^24 lose precision. Do not use a 32-bit target for programs that depend on double precision.

`lith:scalar` gives explicit fixed-width arithmetic on every target. It has branded types `i32`, `u32` and `f32` and functions such as `int`, `uint`, `single`, `iadd`, `imul`, `idiv`, `udiv`, `fadd`, `sqrt` and `sin`. Ordinary JavaScript operators keep their meaning. Division by zero and `i32` overflow in `idiv` throw `RangeError`. The Node implementation is `packages/host-node/src/lith/scalar.mjs`.

## Value encoding

`Value` is 32 bits, and a slot is 4 bytes. Heap objects are aligned, so the two low bits of a pointer are zero.

| Low bits | Meaning |
| --- | --- |
| bit 0 = 1 | Inline float: the 31 high bits of an `f32`. The lowest mantissa bit is dropped |
| `10` | Small integer, `-2^29 <= n < 2^29` |
| `00`, value below 4096 | Specials: null 0, undefined 4, false 8, true 12, exception 16, hole 20 |
| `00`, value 4096 or above | Object pointer, unchanged |

- A larger integer is boxed (`TYPE_BOXED_I32`). It is never truncated.
- A NaN is canonicalized before the low bit is cleared. Clearing that bit of a signaling NaN would give infinity.
- Fixed-width values such as `i64` and port identifiers do not change with the word width.

The Rust type is `Val32` in `crates/lith-abi/src/types.rs`; it becomes `Value` when `target_pointer_width = "32"`. Code generation uses `ValueCodec` (`packages/compiler/src/emit/ir/m5-value-codec.ts`). Offsets and layouts for both widths come from `formal/LithFormal/AbiSpec.lean` through `abi.gen.rs` and `m5-abi.gen.ts`; see [ABI](../architecture/runtime.md#abi). `lith-abi` checks the target layout at compile time, and the layout hash differs between widths.

## Running the check

```sh
bash tests/embedded32/run.sh
```

It needs a built `lith`, Node, Rust with the Thumb target, LLVM and `qemu-system-arm` on the `mps2-an505` machine. It:

1. checks that the Rust target is hard float with 4-byte pointers and builds `lith-abi` for it,
2. builds a probe that compares generated value conversions with `lith-abi`,
3. compiles `tests/embedded32/firmware.ts` in dev and release mode, links it with a `no_std` board file and boots it,
4. compares the output byte for byte, and rejects any software double-precision symbol in the image.

`node tools/embedded32/embedded32.mjs check` verifies the prerequisites offline. `node tools/embedded32/embedded32.mjs setup` downloads the missing Rust standard library and, on Linux AArch64 only, a pinned QEMU into the shared cache, verifying SHA-256 first. It changes neither rustup nor the system.

The gate step `embedded32` runs in the daily tier. When a prerequisite is missing it reports not run (exit 2).

The probe supplies its own small allocator and covers only conversions. The firmware program allocates nothing and returns static strings.
