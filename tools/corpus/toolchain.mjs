// Tools corpus-run needs: libLLVM 23, clang + lld, liblith.a, the allocator source. Looked up in the same order as
// packages/compiler/test/e2e-dev.test.mjs (tests / tools may refer to checkout paths, the driver may not). Missing ones are returned in missing;
// the caller then reports the whole run as NOT RUN and exits 2, which is not a pass.

import { hostTriple } from "../../packages/compiler/src/util/target.ts";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

import { runtimeArchive } from "../../packages/host-node/src/checkout-archive.mjs";
import { findLibLlvm } from "../../packages/host-node/src/libllvm.mjs";

/** `archive: false` for what builds the archives itself: `liblith` is then the path where one may be. */
export function locateTools(lithRoot, env = process.env, { archive = true } = {}) {
  const win = process.platform === "win32";
  const exe = win ? ".exe" : "";
  const missing = [];
  let libllvm;
  try {
    libllvm = findLibLlvm(env);
  } catch (e) {
    missing.push(`libLLVM 23 (${e.message})`);
  }
  const binDirs = [env.LITH_LLVM, env.LITH_HOME && join(env.LITH_HOME, "bin"), "/opt/homebrew/opt/llvm@23/bin"].filter(Boolean);
  const clangDir = binDirs.find((d) => existsSync(join(d, "clang" + exe)));
  // clang -fuse-ld=lld looks in clang's own directory and then PATH (Homebrew's lld is a separate package in /opt/homebrew/bin)
  const lldDirs = [clangDir, ...(env.PATH ?? "").split(delimiter)].filter(Boolean);
  const lld = lldDirs.some((d) => existsSync(join(d, "ld.lld" + exe)) || existsSync(join(d, "ld64.lld" + exe)) || (win && existsSync(join(d, "lld-link.exe"))));
  if (clangDir === undefined) missing.push(`clang (searched ${binDirs.join(", ")})`);
  else if (!lld) missing.push("lld (no ld.lld / ld64.lld / lld-link in clang's directory or PATH)");
  const triple = hostTriple(process.platform, process.arch);
  if (triple === undefined) missing.push(`no triple for this host: ${process.platform}-${process.arch}`);
  const liblith = runtimeArchive(lithRoot, triple ?? "?", env);
  if (archive && !existsSync(liblith)) {
    missing.push(`liblith.a (${liblith}; first node tools/build/archive-check.mjs --build, or set LITH_LIBLITH_A)`);
  }
  const allocatorSource = join(lithRoot, "crates/lith-runtime/allocator/system.c");
  if (!existsSync(allocatorSource)) missing.push(`allocator source ${allocatorSource}`);
  return { missing, libllvm, clang: clangDir && join(clangDir, "clang" + exe), liblith, allocatorSource };
}
