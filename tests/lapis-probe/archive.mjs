// The toolchain of this checkout and the archive of its Lapis part, for the tests that link windows.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { rustTriple } from "../../packages/compiler/src/driver/project/prefix.ts";

const triple = rustTriple(process.platform, process.arch);
export const prefix = process.env.LITH_HOME ?? resolve(import.meta.dirname, "../../out/toolchain", triple);
const shards = join(prefix, "lib", "lith", triple, "shards");
export const lapisArchive = join(shards, "runtime-lapis.a");
// A test may skip where no runtime is built. A built one without this part is broken, or the part has another name now.
if (existsSync(join(shards, "runtime.a")) && !existsSync(lapisArchive)) throw Error("the runtime has no " + lapisArchive);
