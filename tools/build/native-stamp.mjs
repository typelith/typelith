// Keep content identities, not checkout paths or mtimes. The two source groups
// also let the installed compiler use the Node host's tier0 keys.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { hostTriple } from "../../packages/compiler/src/util/target.ts";
import { compilerSourceHashes } from "../../packages/host-node/src/cache-inputs.mjs";

const skip = new Set(["node_modules", "test", "bench", "target", "dist", ".git"]);
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");

function safeRealpath(p) {
  try { return realpathSync(p); } catch { return null; }
}

function walk(root, rel, out, others, without = [], visited = new Set()) {
  const realDir = safeRealpath(join(root, rel));
  if (!realDir || visited.has(realDir)) return;
  visited.add(realDir);
  others?.push(rel);
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    const path = rel + "/" + e.name;
    const target = e.isSymbolicLink() ? statSync(join(root, path), { throwIfNoEntry: false }) : e;
    if (target?.isDirectory()) {
      if (!skip.has(e.name) && !without.includes(path)) walk(root, path, out, others, without, visited);
    } else if (target?.isFile() && !without.includes(path)) out.push(path);
  }
}

/** What the binary is made of, and the tools that make it. test/native-lith-stamp.test.mjs checks that its modules import nothing else. */
export const SOURCE_FILES = ["Cargo.toml", "Cargo.lock", "package.json", "pnpm-lock.yaml", "tsconfig.json",
    "tools/build/native-stamp.mjs", "tools/lith-native.mjs", "tools/build/liblith-cas.mjs",
    "tools/build/checker-archive.mjs", "tools/build/previous.mjs", "tools/build/prefix-publish.mjs", "tools/build/selfhost-project.mjs", "tools/build/licenses.mjs", "packages/compiler/src/driver/toolchain/unwind-tables.ts",
    "tools/gen.mjs", "tools/codegen/gen-dts.mjs", "tools/codegen/gen-rt-bindings.ts",
    "tools/lib/cli.mjs", "tools/lib/exec.mjs", "tools/corpus/toolchain.mjs"];
export const SOURCE_DIRS = [...["compiler", "host-native", "llvm", "std", "tsconfig"].map(name => "packages/" + name), "crates", "tsrs", ".cargo"];
// What `git` ignores is made from other files here and may be made anew after the build (tools/gen.mjs): its sources count, not it.
export const GENERATED = ["packages/std/internal-runtime.d.ts", "packages/std/lith-modules.d.ts"];
export const nativeSourceFiles = (root, others) => sourceFiles(root, SOURCE_FILES, SOURCE_DIRS, others, GENERATED);
export const nativeSourceFingerprint = root => contentHash(root, nativeSourceFiles(root));

/**
 * `files` and every file under `dirs`, without what is not there. `others` gets the rest of what was looked at, the directories and
 * what is not there: the answer is the same until one of these changes. The paths `without` are left out.
 */
export function sourceFiles(root, files, dirs, others, without = []) {
  const there = path => existsSync(join(root, path)) || void others?.push(path);
  const all = files.filter(there);
  for (const dir of dirs) if (there(dir)) walk(root, dir, all, others, without);
  return all;
}

/** One hash of the names and the bytes of the `sourceFiles`. */
export function sourceHash(root, files, dirs) {
  return contentHash(root, sourceFiles(root, files, dirs));
}

export function contentHash(root, files) {
  const h = createHash("sha256");
  for (const path of files.sort()) h.update(path).update("\0").update(digest(join(root, path))).update("\n");
  return h.digest("hex");
}

const EXE = process.platform === "win32" ? ".exe" : "";
export const stampFile = prefix => join(prefix, "bin", "lith.src-sha256");

/** What decides the TIR that the checker of the binary writes: the crate, tsrs, and all that the writer imports. The rest of the front end may be newer. */
export function checkerSourceFiles(root, others) {
  const found = new Set(), todo = ["packages/compiler/src/fe/checker/emit.ts", "packages/compiler/src/fe/checker/server.ts"];
  for (const file of todo) {
    if (found.has(file) || !existsSync(join(root, file))) continue;
    found.add(file);
    for (const [, types, path] of readFileSync(join(root, file), "utf8").matchAll(/^(?:import|export)\b\s*(type\b)?[^"';]*?\bfrom\s+["'](\.{1,2}\/[^"']+)["']/gm)) if (!types) todo.push(posix.join(posix.dirname(file), path));
  }
  return [...found, ...sourceFiles(root, ["tools/build/checker-archive.mjs"], ["crates/lith-checker", "crates/lith-intl-datagen", "tsrs"], others)];
}

// The actual LLVM and link inputs in the prefix, including overrides
// installed by assemblePrefix. Include the provider catalog.
function toolFiles(prefix) {
  const tools = [`bin/clang${EXE}`, `bin/ld.lld${EXE}`, `bin/ld64.lld${EXE}`, `bin/lld-link${EXE}`];
  if (existsSync(join(prefix, "lib"))) {
    for (const name of readdirSync(join(prefix, "lib"))) {
      if (name.startsWith("libLLVM") || name === "LLVM-C.dll" || name.startsWith("liblith_orc_remote") || name.startsWith("lith_orc_remote")) {
        tools.push("lib/" + name);
      }
    }
  }
  // Not the runtimes of other targets, which programs are linked with but not lith
  const dir = "lib/lith/" + hostTriple(process.platform, process.arch) + "/";
  if (existsSync(join(prefix, dir))) {
    tools.push(dir + "lithalloc.o");
    if (existsSync(join(prefix, dir, "exports"))) {
      for (const exp of readdirSync(join(prefix, dir, "exports"))) tools.push(dir + "exports/" + exp);
    }
    const index = join(prefix, dir, "manifest.json");
    if (!existsSync(index)) tools.push(dir + "liblith.a", dir + "liblith.symbols.bin");
    else {
      tools.push(dir + "manifest.json", dir + "abi-manifest.json", dir + "licenses.json");
      for (const shard of Object.values(JSON.parse(readFileSync(index, "utf8")).shards)) {
        tools.push(dir + shard.path);
        if (shard.symbols) tools.push(dir + shard.symbols);
      }
    }
  }
  return tools.sort();
}

/** Everything `nativeStampProblem` reads or looks for, but the binary and its stamp */
export function nativeInputFiles(root, prefix, checkerOnly) {
  const others = [], sources = checkerOnly ? checkerSourceFiles(root, others) : nativeSourceFiles(root, others);
  return [...[...sources, ...others].map(file => join(root, file)), ...(checkerOnly ? [] : toolFiles(prefix).map(file => join(prefix, file)))];
}

export function nativeBuildInputs(root, prefix, release) {
  const config = createHash("sha256").update(JSON.stringify([process.platform, process.arch, process.version, release]));
  for (const tool of toolFiles(prefix)) {
    const file = join(prefix, tool);
    if (existsSync(file)) config.update(tool).update("\0").update(digest(file));
  }
  return { sources: nativeSourceFingerprint(root), checker: contentHash(root, checkerSourceFiles(root)), config: config.digest("hex"), release, ...compilerSourceHashes(root) };
}

/** `stage`: 1 when the previous generation built the binary, which then has its runtime; 2 when a stage 1 did, over the runtime of this checkout. */
function record(inputs, binary, stage) {
  if (!statSync(binary).size) throw Error("empty native lith");
  return Object.entries({ version: 2, sha256: digest(binary), ...inputs, stage }).map(([k, v]) => k + " " + v + "\n").join("");
}

/** The stage that a stamp names. It follows from the previous generation of that build, which no reader of the stamp knows. */
const stageOf = stamp => Number(/^stage ([12])$/m.exec(stamp)?.[1]);

export function stampNativeBuild(root, prefix, before, stage, binary = join(prefix, "bin", "lith" + EXE)) {
  const after = nativeBuildInputs(root, prefix, before.release);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw Error("native build inputs changed during build; refusing to stamp");
  const path = stampFile(prefix);
  const tmp = path + "." + process.pid;
  const targetBin = join(prefix, "bin", "lith" + EXE);
  writeFileSync(tmp, record(after, binary, stage));
  if (binary !== targetBin) renameSync(binary, targetBin);
  renameSync(tmp, path);
}

/** The binary in the prefix was built, with this `release`, from exactly these inputs. */
export function nativeIsCurrent(root, prefix, release) {
  const binary = join(prefix, "bin", "lith" + EXE);
  if (!existsSync(stampFile(prefix)) || !existsSync(binary)) return false;
  const have = readFileSync(stampFile(prefix), "utf8");
  return have === record(nativeBuildInputs(root, prefix, release), binary, stageOf(have));
}

/** Returns null when the stamp matches this checkout, else the failure message. `checkerOnly`: only the binary itself and what its checker is made of. */
export function nativeStampProblem(root, prefix, checkerOnly = false) {
  const path = stampFile(prefix);
  const hint = "native lith is stale: run node tools/lith-native.mjs build";
  if (!existsSync(path)) return `${hint} (${path} is missing)`;
  try {
    const have = readFileSync(path, "utf8");
    if (checkerOnly) {
      const agrees = have.includes("\nsha256 " + digest(join(prefix, "bin", "lith" + EXE)) + "\n") && have.includes("\nchecker " + contentHash(root, checkerSourceFiles(root)) + "\n");
      return agrees ? null : hint + " (its checker is another one)";
    }
    const inputs = nativeBuildInputs(root, prefix, have.includes("\nrelease true\n"));
    return have === record(inputs, join(prefix, "bin", "lith" + EXE), stageOf(have)) ? null : hint + " (binary or build inputs differ)";
  } catch (error) {
    return hint + " (" + error.message + ")";
  }
}
