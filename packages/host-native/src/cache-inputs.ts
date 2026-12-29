// The native lith's tier0 inputs (Node counterpart packages/host-node/src/cache-inputs.mjs):
//
// - cache root: LITH_CACHE_DIR, else the platform cache directory's lith/ (macOS ~/Library/Caches/lith,
//   elsewhere $XDG_CACHE_HOME/lith or ~/.cache/lith);
// - feSource / llvmSource: use the Node source groups recorded at build time only when bound to this executable.
//   Unstamped bootstrap stages and foreign binaries keep an isolated identity (their own SHA-256).
// - checker: the executable itself, which holds the checker (crates/lith-checker);
// - stdLibDts: driver/cache/tree-hash.ts over the prefix's std and @typelith/tsconfig.

import type { CacheInputs } from "../../compiler/src/driver/cache/keys.ts";
import { stdLibDtsHash, treeHash, type TreeFs } from "../../compiler/src/driver/cache/tree-hash.ts";
import { hash, toHex } from "lith:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "lith:fs";
import { join, resolve } from "./host-path.ts";
import { env, execPath, platform } from "lith:process";
import { compilerSources, type CompilerSources } from "./compiler-sources.ts";
import type { NativePrefix } from "./prefix.ts";

import { defaultCacheRoot, readIfExists } from "../../compiler/src/driver/project/host-support.ts";

export function nativeDefaultCacheDir(): string {
  return defaultCacheRoot(env, platform, resolve, join);
}

export const sha256File = (path: string): string => toHex(hash("sha256", readFileSync(path)));

const TREE_FS: TreeFs = {
  entries: (dir: string) => readdirSync(dir, { withFileTypes: true }).map((e) => {
    let kind: "file" | "dir" | "other" = e.isFile() ? "file" : e.isDirectory() ? "dir" : "other";
    if (e.isSymbolicLink()) {
      // symbolic links count as their targets
      const st = statSync(join(dir, e.name), { throwIfNoEntry: false });
      kind = st === undefined ? "other" : st.isFile() ? "file" : st.isDirectory() ? "dir" : "other";
    }
    return { name: e.name, kind };
  }),
  isFile: (path: string): boolean => {
    const st = statSync(path, { throwIfNoEntry: false });
    return st !== undefined && st.isFile();
  },
  fileSha256: sha256File,
  sha256: (text: string): string => toHex(hash("sha256", text)),
};

/** CliHost.treeHash: the content hash of a directory tree (node_modules skipped). */
export function nativeTreeHash(dir: string): string {
  return treeHash(TREE_FS, dir, [""]);
}

/** Only the executing compiler is immutable. Reject in-place toolchain upgrades. */
export class NativeCacheInputs {
  #prefix: NativePrefix;
  #self: string | undefined = undefined;
  #sources: CompilerSources | undefined = undefined;
  #llvm: { real: string; digest: string } | undefined = undefined;

  constructor(prefix: NativePrefix) {
    this.#prefix = prefix;
  }

  inputs(options: string, libllvm: string | undefined): CacheInputs {
    const self = this.#self ?? sha256File(execPath);
    this.#self = self;
    const sources = this.#sources ?? compilerSources(self,
      readIfExists((path: string) => readFileSync(path, "utf8"), execPath + ".src-sha256"));
    this.#sources = sources;
    let llvm = "(no libLLVM: front end only)";
    if (libllvm !== undefined) {
      const real = realpathSync(libllvm);
      llvm = sha256File(real);
      const selected = this.#llvm;
      if (selected !== undefined && (selected.real !== real || selected.digest !== llvm))
        throw new Error("libLLVM changed, restart the compiler");
      this.#llvm = { real, digest: llvm };
    }
    return {
      feSource: sources.feSource,
      llvmSource: sources.llvmSource,
      checker: "tsrs " + self,
      libllvm: llvm,
      stdLibDts: stdLibDtsHash(TREE_FS, this.#prefix.stdRoot, this.#prefix.tsconfigDir),
      options,
    };
  }
}
