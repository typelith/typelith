// Generated from registry-defs.ts and AbiSpec.lean by tools/codegen/gen-rt-bindings.ts.
declare module "lith:internal:core" {
  import type { Bytes } from "lith:internal:runtime";
  enum Constants {
    ATOMIC_ADD = 1,
    ATOMIC_AND = 3,
    ATOMIC_EXCHANGE = 6,
    ATOMIC_OR = 4,
    ATOMIC_STORE = 0,
    ATOMIC_SUB = 2,
    ATOMIC_XOR = 5,
    IDLE_PORT = 5,
    MESSAGE_ERROR_PORT = 2,
    MESSAGE_PORT = 1,
    OWN_ABSENT = 0,
    OWN_DATA = 1,
    OWN_GETTER = 2,
    OWN_INHERITED = 16,
    OWN_NOT_OBJECT = 8,
    OWN_SETTER = 4,
    PORT_KEEP_ALIVE = 2,
    PORT_ONCE = 1,
    STATUS_ABORTED = 3,
    STATUS_CANCELLED = 3,
    STATUS_CLOSED = 5,
    STATUS_DATA_CLONE_ERROR = 8,
    STATUS_DONE = 2,
    STATUS_EXCEPTION = 1,
    STATUS_INVALID_ARGUMENT = 6,
    STATUS_OK = 0,
    STATUS_OUT_OF_MEMORY = 7,
    STATUS_OVERFLOW = 4,
    BRAND_ARRAY_BUFFER = 8,
    BRAND_DATA_VIEW = 13,
    BRAND_DATE = 2,
    BRAND_ERROR = 15,
    BRAND_FINALIZATION_REGISTRY = 7,
    BRAND_MAP = 9,
    BRAND_PROMISE = 4,
    BRAND_REGEXP = 3,
    BRAND_SET = 10,
    BRAND_SHARED_ARRAY_BUFFER = 12,
    BRAND_STD_STATE = 14,
    BRAND_TYPED_ARRAY = 1,
    BRAND_WEAK_MAP = 5,
    BRAND_WEAK_REF = 6,
    BRAND_WEAK_SET = 11,
    TABLE_KIND_DEFAULT = 17,
    TABLE_KIND_SET = 18,
  }
  export { Constants as const };

  export const str: {
    // number of code units
    len(s: string): number;
    // code unit i (0..65535)
    code(s: string, i: number): number;
    // a string of the code units codes[start .. end) (a single ASCII unit gives the runtime's permanent string)
    fromCodes(codes: number[], start: number, end: number): string;
    concat(a: string, b: string): string;
    // code units [start, end); may be an existing string (s itself for all of it, the runtime's permanent string for a single ASCII unit)
    slice(s: string, start: number, end: number): string;
    equals(a: string, b: string): boolean;
    // dst[di .. di+n) = code units [si .. si+n) of s
    copyUnits(dst: Bytes, di: number, s: string, si: number, n: number): void;
    // a string of the code units [start, start + len) of a buffer (copied: later writes to the buffer do not show; a single ASCII unit gives the runtime's permanent string)
    fromCodeUnits(b: Bytes, start: number, len: number): string;
    // all code units are < 0x80
    isAscii(s: string): boolean;
    // order by code units: -1 / 0 / 1
    compare(a: string, b: string): number;
    // index of the first occurrence at or after from (an integer >= 0), or -1. For an empty search, a from beyond the length gives -1
    indexOf(s: string, search: string, from: number): number;
    // a string of the bytes [start, end) of a buffer (each < 0x80)
    fromAscii(b: Bytes, start: number, end: number): string;
    // dst[di .. di+n) = code units [si .. si+n) of s; str.isAscii(s) has to hold
    copyAscii(dst: Bytes, di: number, s: string, si: number, n: number): void;
    // a new ASCII string of n code units with undefined content: fill it with str.writeAscii before reading it or allocating again (for std functions that build strings, such as join)
    allocAscii(n: number): string;
    // a new UTF-16 string of n code units with undefined content: fill it with str.writeUnits before reading it or allocating again, with at least one code unit >= 0x80
    allocUnits(n: number): string;
    // dst[di .. di+n) = code units [si .. si+n) of s, for a dst of str.allocAscii; str.isAscii(s) has to hold
    writeAscii(dst: string, di: number, s: string, si: number, n: number): void;
    // dst[di .. di+n) = code units [si .. si+n) of s, for a dst of str.allocUnits
    writeUnits(dst: string, di: number, s: string, si: number, n: number): void;
    // b[at ..) = Number::toString(x) (x finite and not 0; at most 25 bytes, for which the caller makes room); returns the index after it
    numberAscii(b: Bytes, at: number, x: number): number;
    // when the code units [si .. si+n) are all ASCII, dst[di .. di+n) = them and true; else dst is unchanged and false (the ranges have to be valid)
    tryCopyAscii(dst: Bytes, di: number, s: string, si: number, n: number): boolean;
  };

  export const arr: {
    len(a: readonly unknown[]): number;
    get(a: readonly unknown[], i: number): unknown;
    set(a: unknown[], i: number, v: unknown): void;
    // Check a value against the actual storage, then append; no visible empty slot.
    push(a: unknown[], v: unknown): void;
    // changes the length; new elements are undefined (there are no holes)
    setLen(a: unknown[], n: number): void;
    // a new array of references of length n, all undefined
    alloc(n: number): unknown[];
    // dst[di .. di+n) = src[si .. si+n) (ranges within both lengths, may overlap)
    copy(dst: unknown[], di: number, src: readonly unknown[], si: number, n: number): void;
    // a[start .. end) = v (range within the length)
    fill(a: unknown[], v: unknown, start: number, end: number): void;
    // a new array of a[from .. from+n) (0 <= from and from+n <= the length of a have to hold); for its storage see array-keep-storage
    copyOf(a: readonly unknown[], from: number, n: number): unknown[];
  };

  export const is: {
    number(x: unknown): boolean;
    string(x: unknown): boolean;
    boolean(x: unknown): boolean;
    undefined(x: unknown): boolean;
    null(x: unknown): boolean;
    function(x: unknown): boolean;
    array(x: unknown): boolean;
    bigint(x: unknown): boolean;
  };

  export const f64: {
    // the high / low 32 bits of an f64 (unsigned); an f64 from its two halves
    hiBits(x: number): number;
    loBits(x: number): number;
    fromHiLo(hi: number, lo: number): number;
    // ToInt32 / ToUint32 (modulo, as in JavaScript)
    toInt32(x: number): number;
    toUint32(x: number): number;
    floor(a: f64): f64;
    ceil(a: f64): f64;
    trunc(a: f64): f64;
    sqrt(a: f64): f64;
    abs(a: f64): f64;
    // f64.nearest: to the nearest integer, ties to even, keeping the sign of zero
    nearest(a: f64): f64;
    roundEven(a: f64): f64;
    min(a: f64, b: f64): f64;
    max(a: f64, b: f64): f64;
    copysign(a: f64, b: f64): f64;
    fromI32S(a: i32): f64;
    fromI32U(a: i32): f64;
    toBits(a: f64): i64;
    fromBits(a: i64): f64;
    satToI32S(a: f64): i32;
    satToI32U(a: f64): i32;
  };

  export const meta: {
    // Object literal or bare record
    isPlainObject(o: unknown): boolean;
    // Static standard-library class brand
    stdBrand(o: unknown): i32;
    // for an instance of a class, a new object of that class, as its constructor gets it
    sameClass(o: object): object;
  };

  export const i32: {
    add(a: i32, b: i32): i32;
    sub(a: i32, b: i32): i32;
    mul(a: i32, b: i32): i32;
    divS(a: i32, b: i32): i32;
    divU(a: i32, b: i32): i32;
    remS(a: i32, b: i32): i32;
    remU(a: i32, b: i32): i32;
    and(a: i32, b: i32): i32;
    or(a: i32, b: i32): i32;
    xor(a: i32, b: i32): i32;
    shl(a: i32, b: i32): i32;
    shrS(a: i32, b: i32): i32;
    shrU(a: i32, b: i32): i32;
    eq(a: i32, b: i32): i32;
    ltS(a: i32, b: i32): i32;
    ltU(a: i32, b: i32): i32;
    leS(a: i32, b: i32): i32;
    leU(a: i32, b: i32): i32;
    clz(a: i32): i32;
    ctz(a: i32): i32;
    popcnt(a: i32): i32;
    bswap(a: i32): i32;
    bswap16(a: i32): i32;
  };

  export const i64: {
    add(a: i64, b: i64): i64;
    sub(a: i64, b: i64): i64;
    mul(a: i64, b: i64): i64;
    divS(a: i64, b: i64): i64;
    divU(a: i64, b: i64): i64;
    remS(a: i64, b: i64): i64;
    remU(a: i64, b: i64): i64;
    and(a: i64, b: i64): i64;
    or(a: i64, b: i64): i64;
    xor(a: i64, b: i64): i64;
    shl(a: i64, b: i64): i64;
    shrS(a: i64, b: i64): i64;
    shrU(a: i64, b: i64): i64;
    eq(a: i64, b: i64): i32;
    ltS(a: i64, b: i64): i32;
    ltU(a: i64, b: i64): i32;
    leS(a: i64, b: i64): i32;
    leU(a: i64, b: i64): i32;
    clz(a: i64): i64;
    ctz(a: i64): i64;
    popcnt(a: i64): i64;
    bswap(a: i64): i64;
    wrapToI32(a: i64): i32;
    fromI32S(a: i32): i64;
    fromI32U(a: i32): i64;
  };

  export const f32: {
    floor(a: f32): f32;
    ceil(a: f32): f32;
    trunc(a: f32): f32;
    nearest(a: f32): f32;
    roundEven(a: f32): f32;
    sqrt(a: f32): f32;
    abs(a: f32): f32;
    min(a: f32, b: f32): f32;
    max(a: f32, b: f32): f32;
    copysign(a: f32, b: f32): f32;
    add(a: f32, b: f32): f32;
    sub(a: f32, b: f32): f32;
    mul(a: f32, b: f32): f32;
    div(a: f32, b: f32): f32;
    round(a: f32): f32;
    sin(a: f32): f32;
    cos(a: f32): f32;
    fromF64(a: f64): f32;
    toF64(a: f32): f64;
    toBits(a: f32): i32;
    fromBits(a: i32): f32;
  };

  export const bytes: {
    alloc(length: number): Bytes;
    copy(dst: Bytes, dstOffset: number, src: Bytes, srcOffset: number, length: number): void;
    loadU8(storage: Bytes, byteOffset: number): number;
    loadI8(storage: Bytes, byteOffset: number): number;
    loadU16(storage: Bytes, byteOffset: number): number;
    loadI16(storage: Bytes, byteOffset: number): number;
    loadU32(storage: Bytes, byteOffset: number): number;
    loadI32(storage: Bytes, byteOffset: number): number;
    loadF32(storage: Bytes, byteOffset: number): number;
    loadF64(storage: Bytes, byteOffset: number): number;
    store8(storage: Bytes, byteOffset: number, value: number): void;
    store16(storage: Bytes, byteOffset: number, value: number): void;
    store32(storage: Bytes, byteOffset: number, value: number): void;
    storeF32(storage: Bytes, byteOffset: number, value: number): void;
    storeF64(storage: Bytes, byteOffset: number, value: number): void;
    loadAnyU16(storage: Bytes, byteOffset: number): number;
    loadAnyI16(storage: Bytes, byteOffset: number): number;
    loadAnyU32(storage: Bytes, byteOffset: number): number;
    loadAnyI32(storage: Bytes, byteOffset: number): number;
    loadAnyF32(storage: Bytes, byteOffset: number): number;
    loadAnyF64(storage: Bytes, byteOffset: number): number;
    storeAny16(storage: Bytes, byteOffset: number, value: number): void;
    storeAny32(storage: Bytes, byteOffset: number, value: number): void;
    storeAnyF32(storage: Bytes, byteOffset: number, value: number): void;
    storeAnyF64(storage: Bytes, byteOffset: number, value: number): void;
    isDetached(storage: Bytes): boolean;
    len(storage: Bytes): number;
    fill(storage: Bytes, byteOffset: number, length: number, value: number): void;
  };

  export const big: {
    // throws RangeError when x is not an integer
    fromNumber(x: number): bigint;
    // StringToBigInt; throws SyntaxError for invalid text
    tryParse(s: string): unknown;
    // radix has to be an integer in 2..36
    toString(a: bigint, radix: number): string;
    // rounded to the nearest f64, ties to even
    toNumber(a: bigint): number;
    // bits has to be an integer in 0..2^53-1
    asIntN(bits: number, a: bigint): bigint;
    // bits has to be an integer in 0..2^53-1
    asUintN(bits: number, a: bigint): bigint;
    // digits has to be a decimal literal, with an optional leading '-'
    lit(digits: string): bigint;
    // throws RangeError when the result is too long
    add(a: bigint, b: bigint): bigint;
    // throws RangeError when the result is too long
    sub(a: bigint, b: bigint): bigint;
    // throws RangeError when the result is too long
    mul(a: bigint, b: bigint): bigint;
    // throws RangeError when b is 0
    div(a: bigint, b: bigint): bigint;
    // throws RangeError when b is 0
    rem(a: bigint, b: bigint): bigint;
    // throws RangeError when b is negative
    pow(a: bigint, b: bigint): bigint;
    // throws RangeError when the result is too long
    and(a: bigint, b: bigint): bigint;
    // throws RangeError when the result is too long
    or(a: bigint, b: bigint): bigint;
    // throws RangeError when the result is too long
    xor(a: bigint, b: bigint): bigint;
    // throws RangeError when the result is too long
    shl(a: bigint, b: bigint): bigint;
    // throws RangeError when the result is too long
    sar(a: bigint, b: bigint): bigint;
    neg(a: bigint): bigint;
    not(a: bigint): bigint;
    lt(a: bigint, b: bigint): boolean;
    le(a: bigint, b: bigint): boolean;
    gt(a: bigint, b: bigint): boolean;
    ge(a: bigint, b: bigint): boolean;
    // compares a and x as numbers: -1 / 0 / 1, or NaN when x is NaN (then all four comparisons are false)
    cmpNum(a: bigint, x: number): number;
  };

  export const ffi: {
    // calls function number index of library with the C ABI of signature; std has checked args by the rules of node:ffi
    call(signature: string, library: unknown, index: number, args: readonly unknown[]): unknown;
    // gives fn a static callback slot (a trampoline in .text) of signature: the id of the callback, or -1 when all slots are taken
    callback(signature: string, fn: unknown): number;
    // calls the function at pointer with the C ABI of signature; pointer is a non-zero bigint, and std has checked args by the rules of node:ffi
    callPointer(signature: string, pointer: unknown, args: readonly unknown[]): unknown;
  };

  export const ref: {
    // the address of x, to keep in a number without keeping x alive; the number means nothing but where ref.keep still follows
    address(x: unknown): number;
    // no code; x is alive up to here
    keep(x: unknown): void;
  };

  // On a std class: the fields it declares are internal. On a member of one: that member is. No program finds an internal member by its name.
  export function internal(value: unknown, context: DecoratorContext): void;
  // On a field of a std class: an own property that Object.keys, JSON and spread leave out. On the class: all fields that its instances have from it.
  export function nonEnumerable(value: unknown, context: DecoratorContext): void;
}
