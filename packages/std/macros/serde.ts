// The macros of lith:serde (packages/std/src/lith/serde-api.ts) and of the typed calls of JSON (packages/std/src/serialization/json.ts).
// What they do is in a module of its own, for the reason that ffi.ts gives.
import { defineMacro } from "@typelith/compiler/macro-sdk";
import { calls } from "./serde/calls.ts";

export const decode = defineMacro<(format: unknown, input: unknown, options?: unknown) => unknown>(calls.decode);
export const safeDecode = defineMacro<(format: unknown, input: unknown, options?: unknown) => unknown>(calls.safeDecode);
export const encode = defineMacro<(format: unknown, value: unknown, options?: unknown) => unknown>(calls.encode);
export const codec = defineMacro<(format: unknown, options?: unknown) => unknown>(calls.codec);
// `JSON.parse` and `JSON.stringify` are functions with an implementation: a call that is left as it is runs that.
export const parse = defineMacro<<T>(text: string, reviver?: unknown) => T>(calls.parse);
export const stringify = defineMacro<(value: unknown, replacer?: unknown, space?: unknown) => string>(calls.stringify);
