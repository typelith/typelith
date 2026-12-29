// The previous generation of the native compiler: it builds stage 1 (tools/lith-native.mjs). LITH_BOOTSTRAP names it, as a toolchain prefix
// or as an offline bundle, the file that `lith toolchain import` reads.
//
// Stage 1 is linked with the runtime of the previous generation, because its code follows that ABI. So a toolchain carries the sources of
// its runtime (share/lith/runtime.tar), and the checker of this checkout is compiled against them.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { libLlvmNames } from "../../packages/compiler/src/driver/project/host-support.ts";
import { unpack } from "../../packages/compiler/src/host/commands/source.ts";
import { toolchain } from "../../packages/compiler/src/host/commands/toolchain.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { toolchainIO } from "../../packages/host-node/src/commands/toolchain.mjs";
import { publishLink } from "./prefix-publish.mjs";
import { sourceFiles } from "./native-stamp.mjs";
import { tar } from "./tar.mjs";

const EXE = process.platform === "win32" ? ".exe" : "";
/** In a toolchain: the crates of its runtime. */
export const RUNTIME_SOURCES = "share/lith/runtime.tar";

export function runtimeSources(root, without) {
  return tar(sourceFiles(root, ["Cargo.toml", "Cargo.lock"], ["crates"], undefined, [without])
    .map(name => ({ name, data: readFileSync(join(root, name)) })));
}

export class NoPrevious extends Error {}

/** The prefix of the previous generation. The one place that knows where it comes from. */
async function locate(dir) {
  const given = process.env.LITH_BOOTSTRAP;
  if (!given) {
    throw new NoPrevious("LITH_BOOTSTRAP is not set. The compiler is built by its previous generation: set LITH_BOOTSTRAP to a toolchain prefix or to an offline bundle (docs/toolchain/self-hosting.md)");
  }
  const path = resolve(given), stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) throw new NoPrevious(`LITH_BOOTSTRAP=${given} does not exist`);
  if (stat.isDirectory()) return path;
  const home = join(dir, "installed"), record = join(home, "bundle.json");
  const bundle = JSON.stringify([path, stat.size, stat.mtimeMs]);
  const have = existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : {};
  if (have.bundle === bundle && existsSync(join(have.prefix, "bin/lith" + EXE))) return have.prefix;
  const triple = rustTriple(process.platform, process.arch);
  const { prefix } = await toolchain(toolchainIO, { home, cwd: dir, triple, env: () => undefined }, ["import", path]);
  writeFileSync(record, JSON.stringify({ bundle, prefix }));
  return prefix;
}

/**
 * { exe, home, runtime }: the compiler, the LITH_HOME to run it with and the sources of its runtime. `home` is the previous prefix, but with
 * clang and lld from `prefix`, which link on this machine, and with the LLVM bindings of this checkout: they are part of what is compiled
 * and may use what only the toolchain's own copy may.
 */
export async function previousGeneration(root, prefix) {
  const dir = join(root, "out/bootstrap");
  mkdirSync(dir, { recursive: true });
  const from = await locate(dir);
  const exe = join(from, "bin/lith" + EXE), sources = join(from, RUNTIME_SOURCES);
  for (const file of [exe, sources]) if (!existsSync(file)) throw new NoPrevious(`${from} is no toolchain that can build the compiler: it has no ${file}`);
  const packed = readFileSync(sources);
  const key = createHash("sha256").update(readFileSync(exe)).update(packed).digest("hex").slice(0, 16);
  const home = join(dir, key, "prefix"), runtime = join(dir, key, "runtime");
  if (!existsSync(runtime)) {
    mkdirSync(join(dir, key), { recursive: true });
    const temp = mkdtempSync(join(dir, key, "runtime-"));
    for (const [name, data] of unpack(packed)) {
      mkdirSync(dirname(join(temp, name)), { recursive: true });
      writeFileSync(join(temp, name), data);
    }
    try { renameSync(temp, runtime); } catch (e) { // another build was first
      if (!existsSync(runtime)) throw e;
      rmSync(temp, { recursive: true });
    }
  }
  const entries = path => existsSync(path) ? readdirSync(path) : [];
  const links = new Map();
  const add = (base, part, wanted) => { for (const name of entries(join(base, part))) if (wanted(name)) links.set(join(part, name), join(base, part, name)); };
  const own = ["lith" + EXE, "lith-intl-datagen" + EXE, `lith-intl-datagen${EXE}.id`];
  add(prefix, "bin", name => !own.includes(name));
  add(from, "bin", name => own.includes(name));
  // The libLLVM that the previous compiler was made for, when it has one
  const llvm = libLlvmNames(process.platform).some(name => existsSync(join(from, "lib", name))) ? from : prefix;
  add(llvm, "lib", name => name !== "lith");
  add(from, "lib/lith", name => name !== "llvm");
  for (const [path, target] of links) publishLink(target, join(home, path));
  publishLink(join(root, "packages/llvm"), join(home, "lib/lith/llvm"));
  return { exe, home, runtime };
}
