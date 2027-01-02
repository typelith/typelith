// The Java class through which Java calls a program (`jni` of lith:ffi), for the packager of Android applications: dex needs it at build
// time, and a compiler cannot import the standard library that writes it.
import { callbackClass } from "../../packages/std/src/lith/jni-class.ts";

export const jniClassModule = () => `// AUTO-GENERATED from tools/wire/jni-class-gen.mjs and packages/std/src/lith/jni-class.ts; do not edit.
/** The class file of lith.ffi.Callback, in base64. */
export const CALLBACK_CLASS = "${Buffer.from(callbackClass()).toString("base64")}";
`;
