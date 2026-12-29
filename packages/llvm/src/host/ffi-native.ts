// Native implementation of the host seam #ffi: `lith:ffi` (the std module compatible with node:ffi; packages/std/src/lith/ffi.ts).
export { runtimeSymbols, startProgramWorker } from "lith:internal:jit";
export { dlopen, toBuffer, toString } from "lith:ffi";
export type { DynamicLibrary, FfiDefinition, FfiFunctions } from "lith:ffi";
