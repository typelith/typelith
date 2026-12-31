// Scalar instructions and the typed standard library primitive registry.

export const MK_VOID = 0;
export const MK_I32 = 1;
export const MK_I64 = 2;
export const MK_F32 = 3;
export const MK_F64 = 4;
export const MK_NEVER = 5;

export class ScalarOp {
  // name: the mnemonic of the wasm text format (`f64.floor`). keepsIntegers: an integer argument is returned unchanged (rounding
  // functions; m3-narrow-int then takes an argument in integer form as the result)
  readonly operation: string;
  readonly name: string;
  readonly params: number[];
  readonly result: number;
  readonly keepsIntegers: boolean;
  constructor(name: string, operation: string, params: number[], result: number, keepsIntegers: boolean) {
    this.keepsIntegers = keepsIntegers;
    this.operation = operation;
    this.name = name;
    this.params = params;
    this.result = result;
  }
}

const I = MK_I32;
const L = MK_I64;
const F = MK_F32;
const D = MK_F64;

export const SCALAR_OPS: ScalarOp[] = [];

function add(name: string, operation: string, params: number[], result: number, keepsIntegers = false): void {
  SCALAR_OPS.push(new ScalarOp(name, operation, params, result, keepsIntegers));
}

function integer(ns: string, t: number): void {
  for (const op of ["add", "sub", "mul", "divS", "divU", "remS", "remU", "and", "or", "xor", "shl", "shrS", "shrU"]) {
    add(ns + "." + op, op, [t, t], t);
  }
  for (const op of ["eq", "ltS", "ltU", "leS", "leU"]) add(ns + "." + op, op, [t, t], I);
  for (const op of ["clz", "ctz", "popcnt"]) add(ns + "." + op, op, [t], t);
  add(ns + ".bswap", "bswap", [t], t);
}

function floating(ns: string, t: number): void {
  for (const op of ["floor", "ceil", "trunc", "nearest", "roundEven", "sqrt", "abs"]) {
    add(ns + "." + op, op, [t], t, t === D && op !== "sqrt" && op !== "abs");
  }
  for (const op of ["min", "max", "copysign"]) add(ns + "." + op, op, [t, t], t);
}

integer("i32", I);
integer("i64", L);
floating("f32", F);
floating("f64", D);
add("i32.bswap16", "i32.bswap16", [I], I);
add("i64.wrapToI32", "i64.wrapToI32", [L], I);
add("i64.fromI32S", "i64.fromI32S", [I], L);
add("i64.fromI32U", "i64.fromI32U", [I], L);
for (const op of ["add", "sub", "mul", "div"]) add("f32." + op, "f" + op, [F, F], F);
for (const op of ["round", "sin", "cos"]) add("f32." + op, "f32." + op, [F], F);
add("f32.fromF64", "f32.fromF64", [D], F);
add("f32.toF64", "f32.toF64", [F], D);
add("f32.toBits", "f32.toBits", [F], I);
add("f32.fromBits", "f32.fromBits", [I], F);
add("f64.fromI32S", "f64.fromI32S", [I], D);
add("f64.fromI32U", "f64.fromI32U", [I], D);
add("f64.toBits", "f64.toBits", [D], L);
add("f64.fromBits", "f64.fromBits", [L], D);
add("f64.satToI32S", "f64.satToI32S", [D], I);
add("f64.satToI32U", "f64.satToI32U", [D], I);

export function scalarOpIndex(name: string): number {
  for (let i = 0; i < SCALAR_OPS.length; i++) if ((SCALAR_OPS[i] as ScalarOp).name === name) return i;
  return -1;
}

export function scalarOp(name: string): ScalarOp {
  const k = scalarOpIndex(name);
  if (k < 0) throw new Error("unknown scalar operation " + name);
  return SCALAR_OPS[k] as ScalarOp;
}

// Private std primitive definitions.
// The order of the registry is the numbering of the primitives in HIR. Machine instructions index SCALAR_OPS by `op`.
// Types in signatures are structured: consumers pick the representation by number and parse no text. SIG_TYPE_TEXT has the d.ts spelling.
export const ST_NUMBER = 0;
export const ST_F64 = 1; // the machine's f64 (for MACHINE entries; the same values as number)
export const ST_I32 = 2;
export const ST_I64 = 3;
export const ST_F32 = 4;
export const ST_BOOLEAN = 5;
export const ST_STRING = 6;
export const ST_UNKNOWN = 7;
export const ST_BIGINT = 8;
export const ST_VOID = 9;
export const ST_NEVER = 10;
export const ST_NUMBER_ARRAY = 11;
export const ST_BOOLEAN_ARRAY = 12;
export const ST_STRING_ARRAY = 13;
export const ST_UNKNOWN_ARRAY = 14;
export const ST_READONLY_UNKNOWN_ARRAY = 15;
export const ST_THIS_FN = 16; // `(this: unknown) => unknown` (what __callZero calls)
export const ST_BYTES = 17;
// A number the caller has checked to be an integer in [0, 2^53) (a byte offset or a length): the backend takes it as i64 when
// m3-narrow-int proved it integral and converts it from f64 otherwise.
export const ST_INDEX = 18;
export const ST_OBJECT = 19;
export const SIG_TYPE_TEXT: readonly string[] = [
  "number", "f64", "i32", "i64", "f32", "boolean", "string", "unknown", "bigint", "void", "never",
  "number[]", "boolean[]", "string[]", "unknown[]", "readonly unknown[]", "(this: unknown) => unknown", "Bytes", "number", "object",
];

export interface SigParam {
  readonly name: string;
  readonly type: number; // ST_*
}

export interface IntrinsicSig {
  readonly params: readonly SigParam[];
  readonly ret: number; // ST_*
}

// What follows the name in a d.ts: `(a: T, …): R`
export function sigText(s: IntrinsicSig): string {
  return "(" + s.params.map((p) => p.name + ": " + (SIG_TYPE_TEXT[p.type] as string)).join(", ") + "): " + (SIG_TYPE_TEXT[s.ret] as string);
}

// As written in the table: sig([["s", STR], ["i", NUM]], NUM)
function sig(params: [string, number][], ret: number): IntrinsicSig {
  return { params: params.map(([name, type]) => ({ name, type })), ret };
}

const NUM = ST_NUMBER;
const IDX = ST_INDEX;
const I32 = ST_I32;
const BOOL = ST_BOOLEAN;
const STR = ST_STRING;
const UNK = ST_UNKNOWN;
const BIG = ST_BIGINT;
const VOID = ST_VOID;
const NUM_ARR = ST_NUMBER_ARRAY;
const UNK_ARR = ST_UNKNOWN_ARRAY;
const RO_UNK_ARR = ST_READONLY_UNKNOWN_ARRAY;

/**
 * The element a byte load / store moves (`bytes.load*` / `bytes.store*`), declared once on the row: an integer of `bits` bits
 * (signed or not) or a float of `bits` bits. MIR derives the integer range of a load and the integer value operand of a store
 * from it (mir/lowering/intrinsics.ts), the emitter the LLVM type, extension and truncation (emit/ir/m5-registry.ts).
 */
export interface ByteElem {
  readonly access: "load" | "store";
  readonly bits: 8 | 16 | 32 | 64;
  readonly int: boolean;
  readonly signed: boolean;
  /** The address may be unaligned (a DataView's); otherwise it is a multiple of the element size. */
  readonly any: boolean;
}

export class IntrinsicDef {
  elem: ByteElem | undefined = undefined; // bytes.load* / bytes.store*: the element that is moved (ByteElem); undefined otherwise
  op = -1; // MACHINE: the row in SCALAR_OPS; -1 otherwise
  fieldFree = false; // writes no field of a class instance and calls no user code (every MACHINE; see FIELD_FREE for PRIM): m3-licm-bce hoists field reads over it
  readonly name: string;
  readonly sig: IntrinsicSig;
  readonly writes: boolean;
  readonly doc: string[];
  constructor(name: string, sig: IntrinsicSig, writes: boolean, doc: string[]) {
    this.name = name;
    this.sig = sig;
    this.writes = writes;
    this.doc = doc;
  }

}

function prim(name: string, sig: IntrinsicSig, writes: boolean, doc: string[] = []): IntrinsicDef {
  return new IntrinsicDef(name, sig, writes, doc);
}

const PARAM_NAMES = ["a", "b", "c", "d"];

function machineType(k: number): number {
  if (k === MK_VOID) return ST_VOID;
  if (k === MK_NEVER) return ST_NEVER;
  if (k === MK_I32) return ST_I32;
  if (k === MK_I64) return ST_I64;
  if (k === MK_F32) return ST_F32;
  if (k === MK_F64) return ST_F64;
  throw new Error("bad machine kind " + k);
}

// A MACHINE entry: its signature comes from the instruction table
function machine(op: string, doc: string[] = []): IntrinsicDef {
  const o = scalarOp(op);
  const ps: SigParam[] = [];
  for (let i = 0; i < o.params.length; i++) ps.push({ name: PARAM_NAMES[i] as string, type: machineType(o.params[i] as number) });
  const d = new IntrinsicDef(o.name, { params: ps, ret: machineType(o.result) }, false, doc);
  d.op = scalarOpIndex(op);
  return d;
}

// Intrinsic ids for the initial registry entries.
export const IN_STR_LEN = 0;
export const IN_STR_CONCAT = 3;
export const IN_ARR_LEN = 6;
export const IN_ARR_GET = 7;
export const IN_ARR_SET = 8;
export const IN_ARR_ALLOC = 11;
export const IN_IS_NUMBER = 14;
export const IN_IS_STRING = 15;
export const IN_IS_BOOLEAN = 16;
export const IN_IS_FUNCTION = 19;
export const IN_IS_ARRAY = 20;
// The MACHINE entries follow these, in the order of the instruction table (handled by IntrinsicDef.op, so they need no constants)

export const INTRINSICS: IntrinsicDef[] = [
  prim("str.len", sig([["s", STR]], NUM), false, ["number of code units"]),
  prim("str.code", sig([["s", STR], ["i", NUM]], NUM), false, ["code unit i (0..65535)"]),
  prim("str.fromCodes", sig([["codes", NUM_ARR], ["start", NUM], ["end", NUM]], STR), false, ["a string of the code units codes[start .. end) (a single ASCII unit gives the runtime's permanent string)"]),
  prim("str.concat", sig([["a", STR], ["b", STR]], STR), false),
  prim("str.slice", sig([["s", STR], ["start", NUM], ["end", NUM]], STR), false, ["code units [start, end); may be an existing string (s itself for all of it, the runtime's permanent string for a single ASCII unit)"]),
  prim("str.equals", sig([["a", STR], ["b", STR]], BOOL), false),
  prim("arr.len", sig([["a", RO_UNK_ARR]], NUM), false),
  prim("arr.get", sig([["a", RO_UNK_ARR], ["i", NUM]], UNK), false),
  prim("arr.set", sig([["a", UNK_ARR], ["i", NUM], ["v", UNK]], VOID), true),
  prim("arr.push", sig([["a", UNK_ARR], ["v", UNK]], VOID), true, ["Check a value against the actual storage, then append; no visible empty slot."]),
  prim("arr.setLen", sig([["a", UNK_ARR], ["n", NUM]], VOID), true, ["changes the length; new elements are undefined (there are no holes)"]),
  prim("arr.alloc", sig([["n", NUM]], UNK_ARR), false, ["a new array of references of length n, all undefined"]),
  prim("str.copyUnits", sig([["dst", ST_BYTES], ["di", NUM], ["s", STR], ["si", NUM], ["n", NUM]], VOID), true, ["dst[di .. di+n) = code units [si .. si+n) of s"]),
  prim("str.fromCodeUnits", sig([["b", ST_BYTES], ["start", NUM], ["len", NUM]], STR), false, ["a string of the code units [start, start + len) of a buffer (copied: later writes to the buffer do not show; a single ASCII unit gives the runtime's permanent string)"]),
  prim("is.number", sig([["x", UNK]], BOOL), false),
  prim("is.string", sig([["x", UNK]], BOOL), false),
  prim("is.boolean", sig([["x", UNK]], BOOL), false),
  prim("is.undefined", sig([["x", UNK]], BOOL), false),
  prim("is.null", sig([["x", UNK]], BOOL), false),
  prim("is.function", sig([["x", UNK]], BOOL), false),
  prim("is.array", sig([["x", UNK]], BOOL), false),
  prim("f64.hiBits", sig([["x", NUM]], NUM), false, ["the high / low 32 bits of an f64 (unsigned); an f64 from its two halves"]),
  prim("f64.loBits", sig([["x", NUM]], NUM), false),
  prim("f64.fromHiLo", sig([["hi", NUM], ["lo", NUM]], NUM), false),
  prim("meta.isPlainObject", sig([["o", UNK]], BOOL), false, ["Object literal or bare record"]),
  prim("meta.stdBrand", sig([["o", UNK]], I32), false, ["Static standard-library class brand"]),
  prim("f64.toInt32", sig([["x", NUM]], NUM), false, ["ToInt32 / ToUint32 (modulo, as in JavaScript)"]),
  prim("f64.toUint32", sig([["x", NUM]], NUM), false),
  machine("f64.floor"),
  machine("f64.ceil"),
  machine("f64.trunc"),
  machine("f64.sqrt"),
  machine("f64.abs"),
  machine("f64.nearest", ["f64.nearest: to the nearest integer, ties to even, keeping the sign of zero"]),
  // Copying and filling a range whatever the representation. Precondition: the ranges ([start, end) for fill) are within the lengths; a
  // caller extends an array with arr.setLen first. Overlap is as in memmove. The same storage is one array.copy / array.fill, otherwise
  // each element is converted with the checks of arr.set
  prim("arr.copy", sig([["dst", UNK_ARR], ["di", NUM], ["src", RO_UNK_ARR], ["si", NUM], ["n", NUM]], VOID),
    true,
    ["dst[di .. di+n) = src[si .. si+n) (ranges within both lengths, may overlap)"]),
  prim("arr.fill", sig([["a", UNK_ARR], ["v", UNK], ["start", NUM], ["end", NUM]], VOID), true, ["a[start .. end) = v (range within the length)"]),
  prim("str.isAscii", sig([["s", STR]], BOOL), false,
    ["all code units are < 0x80"]),
  prim("str.compare", sig([["a", STR], ["b", STR]], NUM), false,
    ["order by code units: -1 / 0 / 1"]),
  prim("str.indexOf", sig([["s", STR], ["search", STR], ["from", NUM]], NUM), false,
    ["index of the first occurrence at or after from (an integer >= 0), or -1. For an empty search, a from beyond the length gives -1"]),
  prim("str.fromAscii", sig([["b", ST_BYTES], ["start", NUM], ["end", NUM]], STR), false, ["a string of the bytes [start, end) of a buffer (each < 0x80)"]),
  prim("str.copyAscii", sig([["dst", ST_BYTES], ["di", NUM], ["s", STR], ["si", NUM], ["n", NUM]], VOID), true,
    ["dst[di .. di+n) = code units [si .. si+n) of s; str.isAscii(s) has to hold"]),
  prim("str.allocAscii", sig([["n", NUM]], STR), false,
    ["a new ASCII string of n code units with undefined content: fill it with str.writeAscii before reading it or allocating again (for std functions that build strings, such as join)"]),
  prim("str.allocUnits", sig([["n", NUM]], STR), false,
    ["a new UTF-16 string of n code units with undefined content: fill it with str.writeUnits before reading it or allocating again, with at least one code unit >= 0x80"]),
  prim("str.writeAscii", sig([["dst", STR], ["di", NUM], ["s", STR], ["si", NUM], ["n", NUM]], VOID), true,
    ["dst[di .. di+n) = code units [si .. si+n) of s, for a dst of str.allocAscii; str.isAscii(s) has to hold"]),
  prim("str.writeUnits", sig([["dst", STR], ["di", NUM], ["s", STR], ["si", NUM], ["n", NUM]], VOID), true,
    ["dst[di .. di+n) = code units [si .. si+n) of s, for a dst of str.allocUnits"]),
  // A number in decimal, written directly to a byte buffer
  prim("str.numberAscii", sig([["b", ST_BYTES], ["at", NUM], ["x", NUM]], NUM), true,
    ["b[at ..) = Number::toString(x) (x finite and not 0; at most 25 bytes, for which the caller makes room); returns the index after it"]),
];

// The other rows of the instruction table, in its order
for (const o of SCALAR_OPS) {
  let found = false;
  for (const d of INTRINSICS) if (d.name === o.name) found = true;
  if (!found) INTRINSICS.push(machine(o.name));
}

INTRINSICS.push(prim("arr.copyOf", sig([["a", RO_UNK_ARR], ["from", NUM], ["n", NUM]], UNK_ARR), false,
  ["a new array of a[from .. from+n) (0 <= from and from+n <= the length of a have to hold); for its storage see array-keep-storage"]));

// All byte offsets have been checked by std. The managed storage is an operand of every access.
// Loads and stores are native-endian (the typed-array element order); integer stores write the low bits of ToInt32(value).
// The `Any` ones take an address of any alignment; over shared memory they cost a test and a second path (m5-registry.ts sharedWide).
// byteLength reads the storage's current length (0 once detached), so a bounds check against it also rejects detached storage.
const withElem = (d: IntrinsicDef, elem: ByteElem): IntrinsicDef => { d.elem = elem; return d; };
const byteLoad = (name: string, bits: ByteElem["bits"], int: boolean, signed: boolean, any = false): IntrinsicDef => {
  return withElem(prim(`bytes.${name}`, sig([["storage", ST_BYTES], ["byteOffset", IDX]], NUM), false), { access: "load", bits, int, signed, any });
};
const byteStore = (name: string, bits: ByteElem["bits"], int: boolean, any = false): IntrinsicDef =>
  withElem(prim(`bytes.${name}`, sig([["storage", ST_BYTES], ["byteOffset", IDX], ["value", NUM]], VOID), true), { access: "store", bits, int, signed: false, any });
INTRINSICS.push(
  prim("bytes.alloc", sig([["length", IDX]], ST_BYTES), false),
  prim("bytes.copy", sig([["dst", ST_BYTES], ["dstOffset", IDX], ["src", ST_BYTES], ["srcOffset", IDX], ["length", IDX]], VOID), true),
  byteLoad("loadU8", 8, true, false), byteLoad("loadI8", 8, true, true), byteLoad("loadU16", 16, true, false), byteLoad("loadI16", 16, true, true),
  byteLoad("loadU32", 32, true, false), byteLoad("loadI32", 32, true, true), byteLoad("loadF32", 32, false, false), byteLoad("loadF64", 64, false, false),
  byteStore("store8", 8, true), byteStore("store16", 16, true), byteStore("store32", 32, true), byteStore("storeF32", 32, false), byteStore("storeF64", 64, false),
  byteLoad("loadAnyU16", 16, true, false, true), byteLoad("loadAnyI16", 16, true, true, true), byteLoad("loadAnyU32", 32, true, false, true),
  byteLoad("loadAnyI32", 32, true, true, true), byteLoad("loadAnyF32", 32, false, false, true), byteLoad("loadAnyF64", 64, false, false, true),
  byteStore("storeAny16", 16, true, true), byteStore("storeAny32", 32, true, true), byteStore("storeAnyF32", 32, false, true), byteStore("storeAnyF64", 64, false, true),
  prim("bytes.isDetached", sig([["storage", ST_BYTES]], BOOL), false),
  prim("bytes.len", sig([["storage", ST_BYTES]], IDX), false),
  prim("bytes.fill", sig([["storage", ST_BYTES], ["byteOffset", IDX], ["length", IDX], ["value", NUM]], VOID), true),
);

// BigInt, expanded by emit/ir/m5-registry.ts: i128 / i64 instructions when both sides are inline, else a call of
// the Rust slow path. Those that throw RangeError / SyntaxError (division by 0, negative exponent, too long, bad syntax) count as calls
// (UNKNOWN: neither removed nor hoisted); comparisons and type tests are pure. Appended at the end so that existing numbers stay
export const IN_IS_BIGINT = INTRINSICS.length;
INTRINSICS.push(prim("is.bigint", sig([["x", UNK]], BOOL), false));
INTRINSICS.push(prim("big.fromNumber", sig([["x", NUM]], BIG), false, ["throws RangeError when x is not an integer"]));
INTRINSICS.push(prim("big.tryParse", sig([["s", STR]], UNK), false, ["StringToBigInt; throws SyntaxError for invalid text"]));
INTRINSICS.push(prim("big.toString", sig([["a", BIG], ["radix", NUM]], STR), false, ["radix has to be an integer in 2..36"]));
INTRINSICS.push(prim("big.toNumber", sig([["a", BIG]], NUM), false, ["rounded to the nearest f64, ties to even"]));
INTRINSICS.push(prim("big.asIntN", sig([["bits", NUM], ["a", BIG]], BIG), false, ["bits has to be an integer in 0..2^53-1"]));
INTRINSICS.push(prim("big.asUintN", sig([["bits", NUM], ["a", BIG]], BIG), false, ["bits has to be an integer in 0..2^53-1"]));
// str.copyAscii with the test first: writes to dst and returns true when the code units [si .. si+n) are all ASCII, else leaves dst alone
// and returns false. __StrBuf.range tests and copies in one runtime call with it
INTRINSICS.push(prim("str.tryCopyAscii", sig([["dst", ST_BYTES], ["di", NUM], ["s", STR], ["si", NUM], ["n", NUM]], BOOL), true,
  ["when the code units [si .. si+n) are all ASCII, dst[di .. di+n) = them and true; else dst is unchanged and false (the ranges have to be valid)"]));
export const IN_SAME_CLASS = INTRINSICS.length;
INTRINSICS.push(prim("meta.sameClass", sig([["o", ST_OBJECT]], ST_OBJECT), false, ["for an instance of a class, a new object of that class, as its constructor gets it"]));

// Literals and operators of bigint . HIR keeps HK_LIT_BIGINT / HK_BINARY / HK_UNARY; m1-lower-hir
// lowers those on bigint to these primitives, as it does number to num.* and strings to str.*. Only emit/ir/m5-registry.ts emits them.
// Arithmetic can throw RangeError (division by 0, negative exponent, too long) and counts as a call; comparisons are pure.
// Appended at the end so that existing numbers stay
export const IN_BIG_LIT = INTRINSICS.length;
INTRINSICS.push(prim("big.lit", sig([["digits", STR]], BIG), false, ["digits has to be a decimal literal, with an optional leading '-'"]));
export const BIG_BINARY_PRIMS: readonly string[] = ["add", "sub", "mul", "div", "rem", "pow", "and", "or", "xor", "shl", "sar"];
export const IN_BIG_ADD = INTRINSICS.length;
for (const op of BIG_BINARY_PRIMS) {
  INTRINSICS.push(prim(`big.${op}`, sig([["a", BIG], ["b", BIG]], BIG), false,
    op === "div" || op === "rem" ? ["throws RangeError when b is 0"] : op === "pow" ? ["throws RangeError when b is negative"] : ["throws RangeError when the result is too long"]));
}
export const IN_BIG_NEG = INTRINSICS.length;
INTRINSICS.push(prim("big.neg", sig([["a", BIG]], BIG), false));
export const IN_BIG_NOT = INTRINSICS.length;
INTRINSICS.push(prim("big.not", sig([["a", BIG]], BIG), false));
export const BIG_COMPARE_PRIMS: readonly string[] = ["lt", "le", "gt", "ge"];
export const IN_BIG_LT = INTRINSICS.length;
for (const op of BIG_COMPARE_PRIMS) INTRINSICS.push(prim(`big.${op}`, sig([["a", BIG], ["b", BIG]], BOOL), false));
export const IN_BIG_CMP_NUM = INTRINSICS.length;
INTRINSICS.push(prim("big.cmpNum", sig([["a", BIG], ["x", NUM]], NUM), false,
  ["compares a and x as numbers: -1 / 0 / 1, or NaN when x is NaN (then all four comparisons are false)"]));

// Static C calls of lith:ffi . Only packages/std/macros/ffi.ts makes them. `signature` has to be a
// string literal: emit/runtime/m5-ffi.ts writes the `call ccc` prototype from it (encoding: hir/intrinsics/ffi-sig.ts). They can write any memory, re-enter
// TS through an FfiCallback and throw, so they count as calls. Appended at the end so that existing numbers stay
export const IN_FFI_CALL = INTRINSICS.length;
INTRINSICS.push(prim("ffi.call", sig([["signature", STR], ["library", UNK], ["index", NUM], ["args", RO_UNK_ARR]], UNK), true,
  ["calls function number index of library with the C ABI of signature; std has checked args by the rules of node:ffi"]));
export const IN_FFI_CALLBACK = INTRINSICS.length;
INTRINSICS.push(prim("ffi.callback", sig([["signature", STR], ["fn", UNK]], NUM), true,
  ["gives fn a static callback slot (a trampoline in .text) of signature: the id of the callback, or -1 when all slots are taken"]));
// The same `call ccc` through a C function pointer (`fromPointer`, such as (*obj.vtable)[slot] of COM); std has checked that pointer is a non-zero bigint
export const IN_FFI_CALL_POINTER = INTRINSICS.length;
INTRINSICS.push(prim("ffi.callPointer", sig([["signature", STR], ["pointer", UNK], ["args", RO_UNK_ARR]], UNK), true,
  ["calls the function at pointer with the C ABI of signature; pointer is a non-zero bigint, and std has checked args by the rules of node:ffi"]));
// Added last: the number of a primitive is its place in this table
INTRINSICS.push(prim("ref.address", sig([["x", UNK]], NUM), false, ["the address of x, to keep in a number without keeping x alive; the number means nothing but where ref.keep still follows"]));
INTRINSICS.push(prim("ref.keep", sig([["x", UNK]], VOID), true, ["no code; x is alive up to here"]));

// Primitives that touch only byte storage, array elements and lengths, or strings: they write no field of a class instance and call no user
// code (m3-licm-bce hoists field reads over them). Listed by hand: this does not follow from `writes`
const FIELD_FREE = [
  "bytes.alloc", "bytes.copy", ...INTRINSICS.filter(d => d.elem !== undefined).map(d => d.name),
  "bytes.len", "bytes.isDetached", "bytes.fill",
  "arr.len", "arr.get", "arr.set", "arr.push", "arr.setLen", "arr.fill", "arr.copyOf",
  "str.fromCodes", "str.copyUnits", "str.fromCodeUnits", "str.fromAscii", "str.copyAscii", "str.numberAscii", "str.tryCopyAscii",
  "str.allocAscii", "str.allocUnits", "str.writeAscii", "str.writeUnits",
];
for (const name of FIELD_FREE) {
  const d = INTRINSICS.find((x) => x.name === name);
  if (d === undefined) throw new Error(`FIELD_FREE: no intrinsic ${name}`);
  d.fieldFree = true;
}
for (const d of INTRINSICS) if (d.op >= 0) d.fieldFree = true;

export function intrinsicId(name: string): number {
  for (let i = 0; i < INTRINSICS.length; i++) if ((INTRINSICS[i] as IntrinsicDef).name === name) return i;
  return -1;
}
