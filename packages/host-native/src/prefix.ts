// Where the native lith finds its toolchain (the layout below):
//): LITH_HOME, else the prefix its own executable is in (<prefix>/bin/lith, symbolic links resolved). The
// prefix must have lib/lith/std. Nothing here knows a repository checkout: the checkout's prefix is assembled by
// tools/lith-native.mjs, and a copy made with `cp -RL` works anywhere.
//
//   <prefix>/bin/lith, bin/clang (with lld), bin/lith.licenses.txt (release)
//   <prefix>/lib/lith/std/                  the std package the front end compiles (packages/std)
//   <prefix>/lib/lith/tsconfig/tsconfig.json @typelith/tsconfig (generated projects extend it)
//   <prefix>/lib/lith/compiler/{src,package.json} the compiler sources a MacroWorker program imports
//   <prefix>/lib/lith/llvm/                  @typelith/llvm, the toolchain's LLVM package (the only lith:internal:jit importers)
//   <prefix>/lib/lith/<rust triple>/liblith.a, lithalloc.o
//   <prefix>/lib/libLLVM{-23.so,.so.23.1,.dylib,…} unless LITH_LIBLLVM names the library (missing LITH_LIBLLVM throws) or
//                                        LITH_LLVM the bin directory of an LLVM, whose ../lib is looked in

import { libLlvmNames } from "../../compiler/src/driver/project/host-support.ts";
import { existsSync, realpathSync } from "lith:fs";
import { dirname, join, resolve } from "./host-path.ts";
import { env, execPath, platform } from "lith:process";

export interface NativePrefix {
  readonly root: string;
  readonly stdRoot: string;
  readonly tsconfigDir: string;
  readonly baseTsconfig: string;
  readonly compilerSrc: string;
  readonly llvmRoot: string;
}

/** LITH_HOME, else the directory above that of the executable. */
export function prefixRoot(): string {
  const home = env["LITH_HOME"];
  return home !== undefined && home !== "" ? resolve(home) : dirname(dirname(realpathSync(execPath)));
}

/** The prefix (prefixRoot), or an Error saying what was looked at. `complete`: false for a command that compiles nothing:
 * `lith toolchain` also runs from a lith alone (install.sh), and repairs a prefix that lost its library. */
export function locatePrefix(complete: boolean): NativePrefix {
  const home = env["LITH_HOME"], root = prefixRoot();
  const std = join(root, "lib", "lith", "std");
  if (complete && !existsSync(std)) {
    const from = home !== undefined && home !== "" ? "LITH_HOME" : `the executable ${execPath}`;
    throw new Error(`no lith toolchain prefix at ${root} (from ${from}): ${std} is missing`);
  }
  const tsconfigDir = join(root, "lib", "lith", "tsconfig");
  return {
    root, stdRoot: std, tsconfigDir, baseTsconfig: join(tsconfigDir, "tsconfig.json"),
    compilerSrc: join(root, "lib", "lith", "compiler", "src"), llvmRoot: join(root, "lib", "lith", "llvm"),
  };
}

const LLVM_NAMES: readonly string[] = libLlvmNames(platform);

/** libLLVM 23: explicit LITH_LIBLLVM (throws immediately if absent), else beside LITH_LLVM, else <prefix>/lib/<libLlvmNames>; throws saying what was looked at. */
export function locateLibLlvm(prefix: NativePrefix): string {
  const given = env["LITH_LIBLLVM"];
  if (given !== undefined && given !== "") {
    const resolved = resolve(given);
    if (existsSync(resolved)) return resolved;
    throw new Error(`LITH_LIBLLVM=${given} does not exist`);
  }
  const bin = env["LITH_LLVM"];
  const tried: string[] = [];
  for (const dir of [...bin ? [join(bin, "..", "lib")] : [], join(prefix.root, "lib")]) for (const name of LLVM_NAMES) {
    const p = join(dir, name);
    // Its own libraries are looked for beside the path it is opened with, and the prefix of a checkout has only a link to it
    if (existsSync(p)) return realpathSync(p);
    tried.push(p);
  }
  throw new Error(`no libLLVM 23; looked at LITH_LIBLLVM and ${tried.join(", ")}`);
}
