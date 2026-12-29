import { join, resolve } from "node:path";
import { rustTriple } from "../../packages/compiler/src/driver/project/prefix.ts";

const root = resolve(import.meta.dirname, "../..");
export function toolchain(home = process.env.LITH_HOME) {
  const triple = rustTriple(process.platform, process.arch);
  const prefix = home ?? join(root, "out/toolchain", triple);
  return { triple, prefix, libDir: join(prefix, "lib/lith", triple) };
}
