// Explicit operations keep JavaScript's ordinary arithmetic operators unchanged.
// Public brands are distinct from the compiler-private globals of the same names.
import { i32, f32 } from "lith:internal:core";

type Signed = number & { readonly scalarBrand_i32: unique symbol };
type Unsigned = number & { readonly scalarBrand_u32: unique symbol };
type Single = number & { readonly scalarBrand_f32: unique symbol };
/** 64-bit integers are bigints. The types say how a value is written and checked at the edge of a program (lith:serde); arithmetic gives a bigint, which `long` and `ulong` wrap. */
type Long = bigint & { readonly scalarBrand_i64: unique symbol };
type UnsignedLong = bigint & { readonly scalarBrand_u64: unique symbol };
export type { Signed as i32, Unsigned as u32, Single as f32, Long as i64, UnsignedLong as u64 };

export function long(x: bigint): Long { return BigInt.asIntN(64, x) as Long; }
export function ulong(x: bigint): UnsignedLong { return BigInt.asUintN(64, x) as UnsignedLong; }

export function int(x: number): Signed { return (x | 0) as Signed; }
export function uint(x: number): Unsigned { return unsigned((x | 0) as i32); }
export function single(x: number): Single { return f32.toF64(f32.fromF64(x)) as Single; }

function signed(x: i32): Signed { return x as number as Signed; }
function word(x: Signed): i32 { return x as number as i32; }
export function iadd(x: Signed, y: Signed): Signed { return signed(i32.add(word(x), word(y))); }
export function isub(x: Signed, y: Signed): Signed { return signed(i32.sub(word(x), word(y))); }
export function imul(x: Signed, y: Signed): Signed { return signed(i32.mul(word(x), word(y))); }
export function idiv(x: Signed, y: Signed): Signed { return signed(i32.divS(word(x), word(y))); }

// These assertions change the signedness of a word without changing its bits.
function bits(x: Unsigned): i32 { return x as number as i32; }
function unsigned(x: i32): Unsigned { return x as number as Unsigned; }
export function uadd(x: Unsigned, y: Unsigned): Unsigned { return unsigned(i32.add(bits(x), bits(y))); }
export function usub(x: Unsigned, y: Unsigned): Unsigned { return unsigned(i32.sub(bits(x), bits(y))); }
export function umul(x: Unsigned, y: Unsigned): Unsigned { return unsigned(i32.mul(bits(x), bits(y))); }
export function udiv(x: Unsigned, y: Unsigned): Unsigned { return unsigned(i32.divU(bits(x), bits(y))); }

function rounded(x: Single): f32 { return x as number as f32; }
function scalar(x: f32): Single { return x as number as Single; }
export function fadd(x: Single, y: Single): Single { return scalar(f32.add(rounded(x), rounded(y))); }
export function fsub(x: Single, y: Single): Single { return scalar(f32.sub(rounded(x), rounded(y))); }
export function fmul(x: Single, y: Single): Single { return scalar(f32.mul(rounded(x), rounded(y))); }
export function fdiv(x: Single, y: Single): Single { return scalar(f32.div(rounded(x), rounded(y))); }
export function sqrt(x: Single): Single { return scalar(f32.sqrt(rounded(x))); }
export function abs(x: Single): Single { return scalar(f32.abs(rounded(x))); }
export function min(x: Single, y: Single): Single { return scalar(f32.min(rounded(x), rounded(y))); }
export function max(x: Single, y: Single): Single { return scalar(f32.max(rounded(x), rounded(y))); }
export function floor(x: Single): Single { return scalar(f32.floor(rounded(x))); }
export function ceil(x: Single): Single { return scalar(f32.ceil(rounded(x))); }
export function trunc(x: Single): Single { return scalar(f32.trunc(rounded(x))); }
export function round(x: Single): Single { return scalar(f32.round(rounded(x))); }
export function sin(x: Single): Single { return scalar(f32.sin(rounded(x))); }
export function cos(x: Single): Single { return scalar(f32.cos(rounded(x))); }
