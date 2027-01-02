// Gives the packager of Android applications the classes that `jni` of lith:ffi makes at run time on a desktop: dex needs them at build time,
// and the compiler cannot import the standard library that writes them.
import { readFileSync } from "node:fs";

const SOURCE = "packages/std/src/lith/jni-class.ts";
export const jniClassModule = () => `// AUTO-GENERATED from tools/wire/jni-class-gen.mjs: a copy of ${SOURCE}; do not edit.
${readFileSync(new URL("../../" + SOURCE, import.meta.url), "utf8").replace(/^(?:\/\/.*\n)+/, "")}`;
