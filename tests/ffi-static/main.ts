// (e2e-ffi.test.mjs; native only: FfiCallback, fixedArgs and toBuffer(..., false) views are Lith's): static C
// calls with more than 8 mixed arguments, snprintf variadics, qsort callbacks, an exception thrown by a callback, closing
// the library from a callback during one of its own calls, the callback pool limit and zero-copy views.
import { FfiCallback, dlopen, toBuffer, toString } from "lith:ffi";
import { argv } from "lith:process";

const ABI_PATH = argv[2] ?? "";

function attempt(what: string, f: () => unknown): void {
  try {
    const v = f();
    console.log(what, "->", typeof v === "bigint" ? String(v) + "n" : String(v));
  } catch (e) {
    const err = e as Error;
    console.log(what, "throws", err.name + ":", err.message);
  }
}

const ABI = {
  lith_ffi_mix: {
    arguments: ["int32", "double", "int8", "float", "int64", "int16", "double", "uint32", "double", "int32", "float", "uint8", "double", "int64"],
    return: "double",
  },
  lith_ffi_neg8: { arguments: ["int8"], return: "int8" },
  lith_ffi_wrap16: { arguments: ["uint16"], return: "uint16" },
  lith_ffi_apply: { arguments: [{ callback: { arguments: ["int32", "double", "int64"], return: "int32" } }, "int32"], return: "int32" },
  lith_ffi_apply64: { arguments: [{ callback: { arguments: ["string"], return: "int64" } }, "string"], return: "int64" },
} as const;

const abi = dlopen(ABI_PATH, ABI);
const f = abi.functions;
attempt("mix 14 args", () => f.lith_ffi_mix(1, 0.5, -3, 0.25, -4n, -5, 2, 4000000000, 0.125, -6, 1.5, 200, 3, 9007199254740993n));
attempt("neg8", () => f.lith_ffi_neg8(-128));
attempt("wrap16", () => f.lith_ffi_wrap16(65535));
const sum = new FfiCallback({ arguments: ["int32", "double", "int64"], return: "int32" }, (x, d, big) => x * 10 + d * 2 + Number(big));
attempt("apply", () => f.lith_ffi_apply(sum, 4));
attempt("apply pointer", () => f.lith_ffi_apply(sum.pointer, 1));
const len = new FfiCallback({ arguments: ["pointer"], return: "int64" }, (p) => BigInt((toString(p) ?? "").length));
attempt("apply64", () => f.lith_ffi_apply64(len, "seven!!"));
attempt("apply arity", () => (f.lith_ffi_apply as unknown as (...a: unknown[]) => unknown)(sum));
attempt("apply not a callback", () => (f.lith_ffi_apply as unknown as (...a: unknown[]) => unknown)("x", 1));

const LIBC = {
  snprintf: { arguments: ["buffer", "uint64", "string", "int32", "double", "string", "int64", "int32", "double", "int32", "double", "int32", "double"], fixedArgs: 3, return: "int32" },
  qsort: { arguments: ["buffer", "uint64", "uint64", { callback: { arguments: ["pointer", "pointer"], return: "int32" } }], return: "void" },
  strlen: { arguments: ["string"], return: "uint64" },
  strdup: { arguments: ["string"], return: "pointer" },
  free: { arguments: ["pointer"], return: "void" },
} as const;

function openLibc() {
  try {
    return dlopen("libc.so.6", LIBC);
  } catch {
    return dlopen("/usr/lib/libSystem.B.dylib", LIBC);
  }
}

const libc = openLibc();
const c = libc.functions;
const out = new Uint8Array(128);
attempt("snprintf", () => {
  const n = c.snprintf(out, 128n, "%d|%.3f|%s|%lld|%d|%.1f|%d|%.2f|%d|%.1f", -42, 3.14159, "mid", -9007199254740993n, 7, 2.5, 8, 0.25, 9, -1.5);
  return n + " " + new TextDecoder().decode(out.subarray(0, n));
});

// qsort over int32 elements: the comparator reads both through zero-copy views.
const words = new Int32Array([5, -1, 9, 3, -7, 0]);
const elem = (p: bigint): number => new Int32Array(toBuffer(p, 4, false).buffer)[0] as number;
const ascending = new FfiCallback({ arguments: ["pointer", "pointer"], return: "int32" }, (a, b) => elem(a) - elem(b));
attempt("qsort", () => {
  c.qsort(words, 6n, 4n, ascending);
  return Array.from(words).join(",");
});

// The comparator throws on its first call: qsort runs on (the trampoline returns 0 without running TS again), then the
// exception reaches the caller.
let calls = 0;
const failing = new FfiCallback({ arguments: ["pointer", "pointer"], return: "int32" }, () => {
  calls++;
  throw new RangeError("comparator failed");
});
attempt("qsort throwing comparator", () => c.qsort(new Int32Array([3, 2, 1]), 3n, 4n, failing));
attempt("comparator ran once", () => calls);
attempt("bad callback result", () => c.qsort(new Int32Array([2, 1]), 2n, 4n, new FfiCallback({ arguments: ["pointer", "pointer"], return: "int32" }, () => 1.5)));

// toBuffer(pointer, length, false): a live view of foreign memory.
const dup = c.strdup("abc");
const view = toBuffer(dup, 3, false);
view[0] = 65;
attempt("view writes through", () => toString(dup));
attempt("copy is a snapshot", () => {
  const copy = toBuffer(dup, 3);
  view[1] = 66;
  return String.fromCharCode(copy[1] as number) + toString(dup);
});
attempt("view of null", () => toBuffer(0n, 1, false));
c.free(dup);

// The pool of a signature has 16 slots for the whole process; closed slots are never handed out again. (The array is
// typed with the callbacks' own signature: class type arguments are invariant in Lith's type model.)
const U16 = { arguments: ["uint16"], return: "uint16" } as const;
const pool: FfiCallback<typeof U16>[] = [];
attempt("pool", () => {
  for (let i = 0; i < 17; i++) pool.push(new FfiCallback(U16, (x) => x));
  return pool.length;
});
attempt("pool size", () => pool.length);
for (const cb of pool) cb.close();
attempt("pool after close", () => new FfiCallback(U16, (x) => x).pointer);

// Closing the library from a callback during one of its own calls: new calls throw at once, the call in flight finishes,
// and the library is unloaded when it returns.
const closer = new FfiCallback({ arguments: ["pointer", "pointer"], return: "int32" }, (a, b) => {
  if (calls === 1) {
    calls++;
    libc.lib.close();
    attempt("call during close", () => c.strlen("x"));
  }
  return elem(a) - elem(b);
});
const late = new Int32Array([2, 1, 3]);
attempt("qsort closing", () => {
  c.qsort(late, 3n, 4n, closer);
  return Array.from(late).join(",");
});
attempt("after close", () => c.strlen("x"));
attempt("close again", () => libc.lib.close());
abi.lib.close();
