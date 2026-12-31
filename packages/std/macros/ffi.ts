// The macros of lith:ffi (packages/std/src/lith/ffi.ts): their signatures. A program sees only the types of a file that defines macros, and
// `lith` is a program that has to have these built in once (packages/host-native/src/own-macros-stage1.ts), so what they do is in ffi/expand.ts.
import { defineMacro } from "@typelith/compiler/macro-sdk";
import { calls } from "./ffi/expand.ts";

export const dlopen = defineMacro<(path: string, definitions?: unknown, options?: unknown) => unknown>(calls.dlopen);
export const fromPointer = defineMacro<(pointer: bigint, definition: unknown) => unknown>(calls.fromPointer);
/** The slot of an `FfiCallback`: a C function that calls `fn`. */
export const callbackSlot = defineMacro<(definition: unknown, fn: unknown) => number>(calls.callbackSlot);
