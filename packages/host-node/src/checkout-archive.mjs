// The runtime in one file. In a checkout it lies beside the shards, which it is put together from (tools/build/liblith-cas.mjs).
import { join } from "node:path";

export const checkoutArchive = (root, triple) => join(root, "out/toolchain", triple, "lib/lith", triple, "liblith.a");

export function runtimeArchive(root, triple, env = process.env) {
  return env.LITH_LIBLITH_A ?? (env.LITH_HOME ? join(env.LITH_HOME, "lib/lith", triple, "liblith.a") : checkoutArchive(root, triple));
}
