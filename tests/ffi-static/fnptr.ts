// (e2e-ffi.test.mjs; native only: fromPointer is Lith's): C function pointers called directly through the
// static `call ccc` — a pointer a C function returned, a COM-shaped object's vtable slots ((*obj.vtbl)[k], read with a
// zero-copy toBuffer view), a callback argument through a vtable slot, a libc variadic reached by its address, and the
// checks (null pointer, arity, argument types).
import { FfiCallback, dlopen, fromPointer, toBuffer } from "lith:ffi";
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

const abi = dlopen(argv[2] ?? "", {
  lith_ffi_counter_new: { arguments: ["int32"], return: "pointer" },
  lith_ffi_scaler: { arguments: [], return: "pointer" },
} as const);

const scale = fromPointer(abi.functions.lith_ffi_scaler(), { arguments: ["int32", "int32"], return: "int32" } as const);
attempt("scaler", () => scale(7, -6));

/** Slot `k` of the vtable of the object at `obj` (its first word points at the table). */
function slot(obj: bigint, k: number): bigint {
  const vtbl = new DataView(toBuffer(obj, 8, false).buffer).getBigUint64(0, true);
  return new DataView(toBuffer(vtbl, 8 * (k + 1), false).buffer).getBigUint64(8 * k, true);
}

const obj = abi.functions.lith_ffi_counter_new(40);
const addRef = fromPointer(slot(obj, 0), { arguments: ["pointer"], return: "uint32" } as const);
const release = fromPointer(slot(obj, 1), { arguments: ["pointer"], return: "uint32" } as const);
const add = fromPointer(slot(obj, 2), { arguments: ["pointer", "int32", "double"], return: "int32" } as const);
const visit = fromPointer(slot(obj, 3), {
  arguments: ["pointer", { callback: { arguments: ["int32", "int64"], return: "int64" } }, "int32"],
  return: "int64",
} as const);
attempt("AddRef", () => addRef(obj));
attempt("add", () => add(obj, 5, 0.5));
attempt("add again", () => add(obj, -10, 2));
const fold = new FfiCallback({ arguments: ["int32", "int64"], return: "int64" }, (v, acc) => acc * 10n + BigInt(v));
attempt("visit with a callback", () => visit(obj, fold, 3));
attempt("visit arity", () => (visit as unknown as (...a: unknown[]) => unknown)(obj, fold));
attempt("add bad argument", () => (add as unknown as (...a: unknown[]) => unknown)(obj, 1.5, 1));
attempt("Release", () => release(obj));
attempt("Release last", () => release(obj));
fold.close();

const LIBC = { strlen: { arguments: ["string"], return: "uint64" } } as const;
function openLibc() {
  try {
    return dlopen("libc.so.6", LIBC);
  } catch {
    return dlopen("/usr/lib/libSystem.B.dylib", LIBC);
  }
}
const libc = openLibc();
const snprintf = fromPointer(libc.lib.getSymbol("snprintf"), {
  arguments: ["buffer", "uint64", "string", "int32", "double"], fixedArgs: 3, return: "int32",
} as const);
const out = new Uint8Array(32);
attempt("snprintf by address", () => snprintf(out, 32n, "%d|%.2f", -12, 2.5));
attempt("snprintf wrote", () => new TextDecoder().decode(out.subarray(0, 8)));
attempt("null pointer", () => fromPointer(0n, { arguments: [], return: "void" } as const));
attempt("not a pointer", () => fromPointer(-1n, { arguments: [], return: "void" } as const));
