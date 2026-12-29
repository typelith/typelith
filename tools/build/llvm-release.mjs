// The LLVM of tools/build/llvm.json as one directory, for developers and the CI: with it nobody installs LLVM. It has what a toolchain
// release downloads and what only building lith needs: the LLVM tools and headers, and clang++.
//
//   node tools/build/llvm-release.mjs <new directory> [--target <triple>] [--from <directory of the downloaded files>]
//
// Then LITH_LLVM=<directory>/bin.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { llvmMembers } from "../../packages/compiler/src/host/commands/llvm.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { parse } from "../lib/cli.mjs";

const { values, positionals: [output, extra] } = parse(process.argv.slice(2), ["target", "from"], []);
if (!output || extra !== undefined) throw Error("usage: node tools/build/llvm-release.mjs <new directory> [--target <triple>] [--from <dir>]");
const to = resolve(output), target = values.target ?? rustTriple(process.platform, process.arch);
if (existsSync(to)) throw Error(to + " exists");
const llvm = JSON.parse(readFileSync(join(import.meta.dirname, "llvm.json"), "utf8"));
const io = { digest: bytes => createHash("sha256").update(bytes).digest("hex"), decompress: bytes => zstdDecompressSync(bytes), read: path => readFileSync(path) };
mkdirSync(dirname(to), { recursive: true });
using temp = mkdtempDisposableSync(join(dirname(to), ".llvm-"));
const out = join(temp.path, "out");
for (const group of ["llvm", "llvm-dev"]) {
  for (const [path, { data, executable }] of await llvmMembers(io, llvm, target, group, values.from)) {
    const file = join(out, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
    if (executable) chmodSync(file, 0o755);
  }
}
renameSync(out, to);
console.log(`LLVM ${llvm.version}: LITH_LLVM=${join(to, "bin")}`);
