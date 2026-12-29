import { readFileSync } from "node:fs";
import { runtimeArchive } from "../../../host-node/src/checkout-archive.mjs";
import { compileAllocator } from "../../../host-node/src/allocator.mjs";
import { openLlvm } from "../../../host-node/src/libllvm.mjs";
import { readLiblithManifest } from "../../src/driver/project/prefix.ts";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { findLibLlvm } from "../../../host-node/src/libllvm.mjs";
import { rustTriple } from "../../src/driver/project/prefix.ts";
import { failInGate } from "./front-end.mjs";

export function locateTools(LITH, archive) {
  const missing = [];
  let libllvm;
  try { libllvm = findLibLlvm(); } catch (e) { missing.push(`libLLVM 23 (${e.message})`); }
  // with -fuse-ld=lld clang looks for ld.lld / ld64.lld in its own bin directory and then PATH (Homebrew's llvm@23 has no lld, lld is in /opt/homebrew/bin),
  // the same search as packages/llvm/test/hello-link.test.mjs
  const binDirs = [process.env.LITH_LLVM, process.env.LITH_HOME && join(process.env.LITH_HOME, "bin"), "/opt/homebrew/opt/llvm@23/bin"].filter(Boolean);
  const clangDir = binDirs.find((d) => existsSync(join(d, "clang")));
  const lldDirs = [clangDir, ...(process.env.PATH ?? "").split(delimiter)].filter(Boolean);
  const hasLld = lldDirs.some((d) => existsSync(join(d, "ld.lld")) || existsSync(join(d, "ld64.lld")));
  if (clangDir === undefined) missing.push(`clang (searched ${binDirs.join(", ")})`);
  else if (!hasLld) missing.push(`lld (searched ${clangDir} and PATH)`);
  let triple;
  try { triple = rustTriple(process.platform, process.arch); } catch (e) { missing.push(e.message); }
  let liblith;
  if (archive) {
    try { liblith = archive(); } catch (e) { missing.push(e.message); }
  } else {
    liblith = runtimeArchive(LITH, triple ?? "?");
    if (!existsSync(liblith)) missing.push(`liblith.a (${liblith}; first node tools/build/archive-check.mjs --build)`);
  }
  if (missing.length > 0) failInGate(missing);
  return { missing, libllvm, clang: clangDir && join(clangDir, "clang"), liblith };
}

export function openNativeTools(root, tools, work) {
  const archiveBytes = new Uint8Array(readFileSync(tools.liblith));
  const manifest = readLiblithManifest(archiveBytes);
  const allocator = join(work, "lithalloc.o");
  compileAllocator(tools.clang, join(root, "crates/lith-runtime/allocator/system.c"), allocator);
  return { archiveBytes, manifest, allocator, llvm: openLlvm(tools.libllvm) };
}
