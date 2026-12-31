// C scalar conversions of static lith:ffi calls (e2e-ffi.test.mjs; native only). `char` is compared with what the C
// compiler does on this target; a variadic tail is converted to its declared type before the default promotion.
import { FfiCallback, dlopen, fromPointer } from "lith:ffi";
import { argv } from "lith:process";

function attempt(what: string, f: () => unknown): void {
  try {
    const v = f();
    console.log(what, "->", typeof v === "bigint" ? String(v) + "n" : String(v));
  } catch (e) {
    const err = e as Error;
    console.log(what, "throws", err.name + ":", err.message);
  }
}

function attemptName(what: string, f: () => unknown): void {
  try {
    console.log(what, "->", String(f()));
  } catch (e) {
    console.log(what, "throws", (e as Error).name);
  }
}

const abi = dlopen(argv[2] ?? "", {
  lith_ffi_c_char: { arguments: ["int32"], return: "int32" },
  lith_ffi_char_arg: { arguments: ["char"], return: "int32" },
  lith_ffi_char_ret: { arguments: ["int32"], return: "char" },
  lith_ffi_char_callback: { arguments: [{ callback: { arguments: ["char"], return: "char" } }, "int32"], return: "int32" },
  lith_ffi_dirty_callback: { arguments: ["pointer", "int32"], return: "int32" },
  lith_ffi_i64: { arguments: ["int64"], return: "int64" },
  lith_ffi_visit_i64: { arguments: [{ callback: { arguments: ["int32"], return: "int64" } }], return: "int32" },
  lith_ffi_visit_pointer: { arguments: [{ callback: { arguments: ["int32"], return: "pointer" } }], return: "int32" },
} as const);
const vaChar = dlopen(argv[2] ?? "", {
  lith_ffi_va_int: { arguments: ["int32", "char"], fixedArgs: 1, return: "int32" },
  lith_ffi_va_double: { arguments: ["int32", "float"], fixedArgs: 1, return: "double" },
} as const);
const vaNarrow = dlopen(argv[2] ?? "", {
  lith_ffi_va_int: { arguments: ["int32", "int8", "uint8", "int16", "uint16", "bool"], fixedArgs: 1, return: "int32" },
} as const);
const f = abi.functions;

const seen: number[] = [];
const identity = new FfiCallback({ arguments: ["char"], return: "char" }, (c) => {
  seen.push(c);
  return c;
});
for (const x of [-128, -1, 0, 65, 127, 128, 255]) {
  const c = f.lith_ffi_c_char(x);
  const same = [f.lith_ffi_char_arg(x), f.lith_ffi_char_ret(x), vaChar.functions.lith_ffi_va_int(1, x), f.lith_ffi_char_callback(identity, x), seen[seen.length - 1]]
    .map((v) => v === c);
  console.log("char", x, "argument, result, variadic, callback, callback parameter:", same.join(" "));
}
const narrow = [
  new FfiCallback({ arguments: ["int8"], return: "int32" }, (x) => x),
  new FfiCallback({ arguments: ["uint8"], return: "int32" }, (x) => x),
  new FfiCallback({ arguments: ["int16"], return: "int32" }, (x) => x),
  new FfiCallback({ arguments: ["uint16"], return: "int32" }, (x) => x),
];
const char = new FfiCallback({ arguments: ["char"], return: "int32" }, (x) => x);
const bool = new FfiCallback({ arguments: ["bool"], return: "int32" }, (x) => x);
const dirty = (cb: { readonly pointer: bigint }, x: number): number => f.lith_ffi_dirty_callback(cb.pointer, x);
for (const x of [-128, 200, 65535, -65537, 0x12345678, 0x5a5a8180]) {
  console.log("callback parameter with", x, "in its register:", narrow.map((cb) => dirty(cb, x)).join(" "), "char:", dirty(char, x) === f.lith_ffi_c_char(x));
}
// a C _Bool is 0 or 1 in its low byte
console.log("bool callback parameter:", [0, 1, 256, 257, -256, -255].map((x) => dirty(bool, x)).join(" "));
for (const cb of narrow) cb.close();
char.close();
bool.close();
attempt("char out of range", () => vaChar.functions.lith_ffi_va_int(1, 256));

for (const x of [16777217, 0.1, 1e300, -0, NaN]) {
  console.log("variadic float", x, "rounds to f32:", Object.is(vaChar.functions.lith_ffi_va_double(1, x), Math.fround(x)));
}
attempt("variadic narrow: int8", () => vaNarrow.functions.lith_ffi_va_int(1, -128, 255, -32768, 65535, 1));
attempt("variadic narrow: uint8", () => vaNarrow.functions.lith_ffi_va_int(2, -128, 255, -32768, 65535, 1));
attempt("variadic narrow: int16", () => vaNarrow.functions.lith_ffi_va_int(3, -128, 255, -32768, 65535, 1));
attempt("variadic narrow: uint16", () => vaNarrow.functions.lith_ffi_va_int(4, -128, 255, -32768, 65535, 1));

// A value that is no 64-bit integer: a catchable TypeError on both sides of the call, and the library stays usable.
const i64 = f.lith_ffi_i64 as unknown as (x: unknown) => unknown;
for (const x of ["7", true, null, undefined, 1.5, {}, 1n << 63n]) attempt("int64 argument " + typeof x, () => i64(x));
attempt("int64 argument number", () => i64(-7));
for (const x of ["7", true, 1.5, 1n << 64n]) {
  const bad = (): unknown => x;
  // The declared bigint type or the FfiCallback check refuses it, whichever sees it first: only the error's class is fixed.
  attemptName("int64 callback result " + typeof x, () =>
    f.lith_ffi_visit_i64(new FfiCallback({ arguments: ["int32"], return: "int64" }, bad as () => bigint)));
  attemptName("pointer callback result " + typeof x, () =>
    f.lith_ffi_visit_pointer(new FfiCallback({ arguments: ["int32"], return: "pointer" }, bad as () => bigint)));
}
attempt("int64 after the failures", () => i64(9n));
identity.close();
abi.lib.close();
vaChar.lib.close();
vaNarrow.lib.close();

// Each C type as the parameter and the result of a callback, called through its own pointer: every value comes back as it went in.
function through<T>(type: string, values: readonly T[], call: (x: T) => T): void {
  console.log("callback", type + ":", values.map((x) => Object.is(call(x), x)).join(" "));
}
const number = (x: number): number => x;
const bigint = (x: bigint): bigint => x;
const int8 = new FfiCallback({ arguments: ["int8"], return: "int8" }, number);
through("int8", [-128, -1, 0, 127], fromPointer(int8.pointer, { arguments: ["int8"], return: "int8" } as const));
const uint8 = new FfiCallback({ arguments: ["uint8"], return: "uint8" }, number);
through("uint8", [0, 127, 128, 255], fromPointer(uint8.pointer, { arguments: ["uint8"], return: "uint8" } as const));
const int16 = new FfiCallback({ arguments: ["int16"], return: "int16" }, number);
through("int16", [-32768, -1, 0, 32767], fromPointer(int16.pointer, { arguments: ["int16"], return: "int16" } as const));
const uint16 = new FfiCallback({ arguments: ["uint16"], return: "uint16" }, number);
through("uint16", [0, 32767, 32768, 65535], fromPointer(uint16.pointer, { arguments: ["uint16"], return: "uint16" } as const));
// 2^29 and 2^30 are where a small integer of a 32-bit target ends
const int32 = new FfiCallback({ arguments: ["int32"], return: "int32" }, number);
through("int32", [-2147483648, -1073741825, -536870913, -1, 0, 536870912, 1073741824, 2147483647],
  fromPointer(int32.pointer, { arguments: ["int32"], return: "int32" } as const));
const uint32 = new FfiCallback({ arguments: ["uint32"], return: "uint32" }, number);
through("uint32", [0, 536870912, 1073741824, 2147483647, 2147483648, 4294967295],
  fromPointer(uint32.pointer, { arguments: ["uint32"], return: "uint32" } as const));
const int64 = new FfiCallback({ arguments: ["int64"], return: "int64" }, bigint);
through("int64", [-(1n << 63n), -1n, 0n, (1n << 63n) - 1n], fromPointer(int64.pointer, { arguments: ["int64"], return: "int64" } as const));
const uint64 = new FfiCallback({ arguments: ["uint64"], return: "uint64" }, bigint);
through("uint64", [0n, 1n << 63n, (1n << 64n) - 1n], fromPointer(uint64.pointer, { arguments: ["uint64"], return: "uint64" } as const));
const float = new FfiCallback({ arguments: ["float"], return: "float" }, number);
through("float", [0, -0, 1.5, Math.fround(0.1), Infinity, NaN], fromPointer(float.pointer, { arguments: ["float"], return: "float" } as const));
const double = new FfiCallback({ arguments: ["double"], return: "double" }, number);
through("double", [0, -0, 0.1, 5e-324, -Infinity, NaN], fromPointer(double.pointer, { arguments: ["double"], return: "double" } as const));
const pointer = new FfiCallback({ arguments: ["pointer"], return: "pointer" }, bigint);
through("pointer", [0n, 1n, (1n << 48n) - 1n], fromPointer(pointer.pointer, { arguments: ["pointer"], return: "pointer" } as const));
for (const cb of [int8, uint8, int16, uint16, int32, uint32, int64, uint64, float, double, pointer]) cb.close();
