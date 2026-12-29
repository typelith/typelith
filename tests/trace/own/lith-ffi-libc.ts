// lith:ffi against node:ffi (the expected output is Node's, with the import mapped to node:ffi): dlopen libc and libm
// (glibc's sonames, else macOS's libSystem), call through integer, pointer, buffer, string, float and double
// signatures, read results back with toString / toBuffer, and node:ffi's TypeErrors for wrong values and arity.
// The definitions are compile-time constants; `call` widens a bound function to FfiFunction so the wrong
// argument counts and types reach node:ffi's (and lith:ffi's) own checks.
import { dlopen, toBuffer, toString } from "lith:ffi";
import type { FfiFunction } from "lith:ffi";

const LIBC_DEFS = {
  strlen: { arguments: ["string"], return: "uint64" },
  abs: { arguments: ["int32"], return: "int32" },
  labs: { arguments: ["int64"], return: "int64" },
  toupper: { arguments: ["int32"], return: "int32" },
  isdigit: { arguments: ["int32"], return: "int32" },
  strtol: { arguments: ["buffer", "buffer", "int32"], return: "int64" },
  strtoul: { arguments: ["string", "pointer", "int32"], return: "uint64" },
  strdup: { arguments: ["string"], return: "pointer" },
  free: { arguments: ["pointer"], return: "void" },
  memset: { arguments: ["buffer", "int32", "uint64"], return: "pointer" },
  memcmp: { arguments: ["buffer", "string", "uint64"], return: "int32" },
  getenv: { arguments: ["string"], return: "pointer" },
} as const;

const LIBM_DEFS = {
  cos: { arguments: ["double"], return: "double" },
  pow: { arguments: ["double", "double"], return: "double" },
  ldexp: { arguments: ["double", "int32"], return: "double" },
  fabsf: { arguments: ["float"], return: "float" },
  sqrtf: { arguments: ["float"], return: "float" },
  frexp: { arguments: ["double", "buffer"], return: "double" },
  hypot: { arguments: ["double", "double"], return: "double" },
} as const;

function openLibc() {
  try {
    return dlopen("libc.so.6", LIBC_DEFS);
  } catch {
    return dlopen("/usr/lib/libSystem.B.dylib", LIBC_DEFS);
  }
}

function openLibm() {
  try {
    return dlopen("libm.so.6", LIBM_DEFS);
  } catch {
    return dlopen("/usr/lib/libSystem.B.dylib", LIBM_DEFS);
  }
}

const call = (f: unknown, ...args: unknown[]): unknown => (f as FfiFunction)(...args);

function attempt(what: string, f: () => unknown): void {
  try {
    const v = f();
    console.log(what, "->", typeof v === "bigint" ? String(v) + "n" : String(v));
  } catch (e) {
    const err = e as Error;
    console.log(what, "throws", err.name + ":", err.message);
  }
}

// The platform's dlopen / dlsym messages differ: only the kind of error.
function failsWith(what: string, f: () => unknown): void {
  try {
    f();
    console.log(what, "did not throw");
  } catch (e) {
    console.log(what, "throws", (e as Error).name);
  }
}

function hex(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i++) out.push(String(bytes[i]));
  return out.join(",");
}

const libc = openLibc();
const c = libc.functions;

attempt("strlen hello", () => call(c.strlen, "hello"));
attempt("strlen utf8", () => call(c.strlen, "héllo ✓"));
attempt("strlen bytes", () => call(c.strlen, new Uint8Array([97, 98, 0, 99, 0])));
attempt("abs", () => call(c.abs, -42));
attempt("abs min", () => call(c.abs, -2147483647));
attempt("labs bigint", () => call(c.labs, -7n));
attempt("labs number", () => call(c.labs, -9007199254740991));
attempt("toupper", () => call(c.toupper, 97));
attempt("isdigit", () => (call(c.isdigit, 55) as number) !== 0);
attempt("isdigit no", () => call(c.isdigit, 65));
attempt("strtoul null end", () => call(c.strtoul, "4294967296", 0n, 10));

// An out-parameter: char **end in an 8-byte buffer, read back as a pointer into the source buffer.
const source = new TextEncoder().encode("  -77xyz\u0000");
const end = new Uint32Array(2);
attempt("strtol", () => call(c.strtol, source, new Uint8Array(end.buffer), 10));
const endPtr = (BigInt(end[1] as number) << 32n) | BigInt(end[0] as number);
attempt("strtol end", () => toString(endPtr));

const dup = call(c.strdup, "lith ffi ✓") as bigint;
attempt("strdup nonnull", () => dup !== 0n);
attempt("toString", () => toString(dup));
attempt("toBuffer", () => hex(toBuffer(dup, 6, false)));
attempt("toBuffer copy", () => hex(toBuffer(dup, 3, true)));
attempt("free", () => call(c.free, dup));

const bytes = new Uint8Array(8);
attempt("memset window", () => (call(c.memset, bytes.subarray(2), 65, 3n) as bigint) !== 0n);
attempt("memset bytes", () => hex(bytes));
attempt("memset number length", () => (call(c.memset, bytes, 66, 1) as bigint) !== 0n);
attempt("memcmp", () => (call(c.memcmp, bytes, "B", 1n) as number) === 0);
attempt("getenv missing", () => call(c.getenv, "LITH_FFI_SURELY_UNSET_VARIABLE"));
attempt("symbol", () => libc.lib.getSymbol("strlen") !== 0n);

// node:ffi's checks
attempt("arity", () => call(c.abs));
attempt("int32 fraction", () => call(c.abs, 1.5));
attempt("int32 range", () => call(c.abs, 2147483648));
attempt("int32 bigint", () => call(c.abs, 1n));
attempt("int32 negative zero", () => call(c.abs, -0));
attempt("int64 unsafe", () => call(c.labs, 9007199254740992));
attempt("int64 range", () => call(c.labs, 1n << 63n));
attempt("string number", () => call(c.strlen, 5));
attempt("pointer negative", () => call(c.free, -1n));
failsWith("missing symbol", () => libc.lib.getSymbol("lith_ffi_no_such_symbol"));

const libm = openLibm();
const m = libm.functions;
attempt("cos", () => call(m.cos, 0));
attempt("pow", () => call(m.pow, 2, 10));
attempt("ldexp", () => call(m.ldexp, 1.5, 3));
attempt("fabsf", () => call(m.fabsf, -2.25));
attempt("sqrtf", () => call(m.sqrtf, 2));
const exponent = new Int32Array(1);
attempt("frexp", () => call(m.frexp, 48, new Uint8Array(exponent.buffer)));
attempt("frexp exponent", () => exponent[0]);
attempt("hypot", () => call(m.hypot, 3, 4));
attempt("double string", () => call(m.cos, "1"));

failsWith("missing library", () => dlopen("/lith/ffi/no/such/library.so", {}));
failsWith("missing function", () => dlopen(libcPath(), { lith_ffi_no_such_function: { arguments: [], return: "void" } }));

function libcPath(): string {
  try {
    dlopen("libc.so.6", {}).lib.close();
    return "libc.so.6";
  } catch {
    return "/usr/lib/libSystem.B.dylib";
  }
}

libm.lib.close();
attempt("after close", () => call(m.cos, 0));
libc.lib.close();
