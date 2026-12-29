// Cargo resolves a relative target directory from the checkout where the build runs.
import { join, resolve } from "node:path";

export const plainTargetDir = (root, env = process.env) => resolve(root, env.CARGO_TARGET_DIR ?? "target");

export function plainArchive(root, triple, env = process.env) {
  return join(plainTargetDir(root, env), triple, "lith", process.platform === "win32" ? "lith_prebuild.lib" : "liblith_prebuild.a");
}

export function runtimeArchive(root, triple, env = process.env) {
  return env.LITH_LIBLITH_A ?? (env.LITH_HOME ? join(env.LITH_HOME, "lib/lith", triple, "liblith.a") : plainArchive(root, triple, env));
}
