// Common subset of `lith:ffi` / `node:ffi`: the driver imports it only through `#ffi` (imports of package.json). `lith` maps it to `lith:ffi`,
// tests in Node to `node:ffi`. Only the parts the LLVM seam uses are declared; the shapes follow `node:ffi` of Node 26.12.1 and overload 2 of lith:ffi
// (packages/std/src/lith/ffi.ts; the definition table is a compile-time constant, and on lith each function is a direct C call).
export type FfiScalarType =
  | "pointer" | "buffer" | "arraybuffer" | "string"
  | "bool" | "char" | "float" | "double"
  | "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "int64" | "uint64";
export type FfiReturnType = "void" | FfiScalarType;
export type FfiPointerInput = bigint | string | ArrayBufferView | ArrayBuffer;

/** The keys are `arguments` and `return`. node:ffi silently ignores other keys (`parameters`, `result`, `returns` …), so they can only be written in the signature table. */
export interface FfiDefinition {
  readonly arguments: readonly FfiScalarType[];
  readonly return: FfiReturnType;
}
export type FfiParamOf<T extends FfiScalarType> =
  T extends "pointer" | "buffer" | "arraybuffer" | "string" ? FfiPointerInput : T extends "int64" | "uint64" ? bigint | number : number;
export type FfiReturnOf<T extends FfiReturnType> =
  T extends "void" ? void : T extends "pointer" | "string" | "buffer" | "arraybuffer" | "int64" | "uint64" ? bigint : number;
export type FfiArgs<A extends readonly FfiScalarType[]> = { -readonly [K in keyof A]: FfiParamOf<A[K]> };
export type FfiFnOf<D extends FfiDefinition> = (...args: FfiArgs<D["arguments"]>) => FfiReturnOf<D["return"]>;
export type FfiFunctions<Defs extends { readonly [name: string]: FfiDefinition }> = { readonly [K in keyof Defs]: FfiFnOf<Defs[K]> };

export interface DynamicLibrary {
  close(): void;
  getSymbol(name: string): bigint;
}

/**
 * `global` (lith:ffi only; node:ffi has no such parameter and ignores extra arguments, and it uses libuv's RTLD_LAZY, which is already global on macOS): open with
 * RTLD_GLOBAL. lith:ffi defaults to RTLD_LOCAL.
 */
export interface DlopenOptions {
  readonly global?: boolean;
}

export function dlopen<const Defs extends { readonly [name: string]: FfiDefinition }>(
  path: string,
  definitions: Defs,
  options?: DlopenOptions,
): { readonly lib: DynamicLibrary; readonly functions: FfiFunctions<Defs> };

/** Reads a NUL-terminated C string (UTF-8); the null pointer (0n) gives null (with both). */
export function toString(pointer: bigint): string | null;
/** `length` bytes from `pointer`, copied; with `copy` false both give a live view without copying (invalid once the library frees the memory). */
export function toBuffer(pointer: bigint, length: number, copy?: boolean): Uint8Array;

/** MacroWorker (lith only; Node throws): the runtime's C-ABI RuntimeSymbols address (lithrt_runtime_symbols). */
export function runtimeSymbols(): bigint;

/** Minimal Worker interface returned by startProgramWorker (lith:worker's Worker on native lith). */
export interface ProgramWorker {
  postMessage(value: unknown): void;
  on(event: "message" | "error" | "exit", listener: (arg: unknown) => void): void;
  terminate(): Promise<number>;
}

/** MacroWorker (lith only; Node throws): starts a JIT-linked closed-world program in its own isolate & thread. */
export function startProgramWorker(
  program: { readonly info: bigint; readonly init: bigint; readonly checkpoint: bigint; readonly report: bigint },
  options?: { readonly workerData?: unknown },
): ProgramWorker;
