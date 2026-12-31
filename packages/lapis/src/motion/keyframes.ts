import { atCaller, keyframes as keyframesMacro } from "#macros";
import type { Keyframes } from "../styling/native-style.js";
// What the expansion calls: a module that imports only `keyframes` evaluates it first.
import "../host/native/adapter.js";

/** The number of an animation of the native build. The compiler registers the literal before its use. */
export function keyframes(def: Keyframes): number {
  if (atCaller) return keyframesMacro(def) as number;
  throw new Error("lapis: keyframes() was not resolved at compile time");
}
