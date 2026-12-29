import type { Keyframes } from "../styling/native-style.js";
// What the expansion calls: a module that imports only `keyframes` evaluates it first.
import "../host/native/adapter.js";

/** Macro-only native animation identifier. The compiler registers the literal before use. */
/** @lithTrigger */
export declare function keyframes(def: Keyframes): number;
