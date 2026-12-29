import { join, resolve } from "node:path";
import { rustTriple } from "../../packages/compiler/src/driver/project/prefix.ts";

const triple = rustTriple(process.platform, process.arch);
export const prefix = process.env.LITH_HOME ?? resolve(import.meta.dirname, "../../out/toolchain", triple);
export const lapisArchive = join(prefix, "lib", "lith", triple, "shards", "lapis-core.a");
