// The previous generation of the native compiler: it builds stage 1 (tools/lith-native.mjs). LITH_BOOTSTRAP names it, as a toolchain prefix
// or as an offline bundle, the file that `lith toolchain import` reads. Without it the one that bootstrap.json names is fetched.
//
//   node tools/build/previous.mjs <new directory>      only fetches that one: a toolchain without building it. Needs nothing but Node
//
// Stage 1 is linked with the runtime of the previous generation, because its code follows that ABI, and the checker of this checkout is
// compiled against the crates of that runtime. release.json in the prefix names the commit they are in.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { libLlvmNames } from "../../packages/compiler/src/driver/project/host-support.ts";
import { RELEASE_FILE, toolchain } from "../../packages/compiler/src/host/commands/toolchain.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { compareVersions } from "../../packages/compiler/src/util/version.ts";
import { toolchainIO } from "../../packages/host-node/src/commands/toolchain.mjs";
import { publishLink } from "./prefix-publish.mjs";
import { fetchCommit, hasCommit, isCommit } from "./public-commit.mjs";
import { REPOSITORY } from "./release-oci.mjs";

const EXE = process.platform === "win32" ? ".exe" : "";
/** What the runtime of a commit is made of. */
const RUNTIME = ["Cargo.toml", "Cargo.lock", "crates"];

/** What release.json says in the prefix of a checkout. The commit is null when the runtime has changes that are in none. */
export function checkoutRelease(root) {
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  const head = git("rev-parse", "HEAD"), changed = git("status", "--porcelain", "--", ...RUNTIME);
  const commit = head.status === 0 && changed.status === 0 && changed.stdout === "" ? head.stdout.trim() : null;
  return JSON.stringify({ version: "dev", source: { repo: REPOSITORY, commit }, components: [] }, null, 2) + "\n";
}

/** Writes the runtime sources of `commit` into the directory `to`: from this clone, or from `repo` when it does not have the commit. */
function checkoutRuntime(root, { repo, commit }, to) {
  const from = hasCommit(root, commit) ? root : fetchCommit(join(root, "out/bootstrap"), repo, commit);
  if (!from) throw new NoPrevious(`cannot fetch the commit ${commit} of ${repo}, which has the runtime of the previous generation`);
  const archive = execFileSync("git", ["archive", "--format=tar", commit, ...RUNTIME], { cwd: from, maxBuffer: 1 << 30 });
  execFileSync("tar", ["-xf", "-", "-C", to], { input: archive });
  rmSync(join(to, "crates/lith-checker"), { recursive: true, force: true }); // that of this checkout takes its place
}

/** The hash of the ABI that the runtime sources below `root` have: a checkout, or what `previousGeneration` calls `runtime`. */
export function abiOf(root) {
  const file = join(root, "crates/lith-abi/abi.gen.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).layoutHash : undefined;
}

export class NoPrevious extends Error {}

/** What this checkout names as its previous generation: a version in a registry, and the digest of its index. */
const NAMED = "tools/build/bootstrap.json";

/** Fetches the toolchain that the checkout `root` names into the new directory `dir`, which is then its prefix. `options`: those of `toolchain use`. */
export async function fetchPrevious(root, dir, options = []) {
  const { registry, version, digest } = JSON.parse(readFileSync(join(root, NAMED), "utf8"));
  if (!digest) throw new NoPrevious(`${NAMED} names no published toolchain. Set LITH_BOOTSTRAP to a toolchain prefix or to an offline bundle (docs/toolchain/self-hosting.md)`);
  console.error(`fetching lith ${version} from ${registry}`);
  mkdirSync(dirname(dir), { recursive: true });
  const home = mkdtempSync(dir + ".");
  try {
    const env = name => name === "LITH_REGISTRY" ? registry : name === "LITH_LLVM" ? process.env.LITH_LLVM : undefined, triple = rustTriple(process.platform, process.arch);
    let made;
    try {
      made = await toolchain(toolchainIO, { home, cwd: home, triple, env }, ["use", version + "@" + digest, ...options]);
    } catch (error) {
      throw new NoPrevious(`cannot fetch lith ${version} for ${triple} from ${registry}: ${error.message}. LITH_BOOTSTRAP can name a toolchain that is here`, { cause: error });
    }
    try { renameSync(made.prefix, dir); } catch (error) { if (!existsSync(dir)) throw error; } // another build was first
  } finally { rmSync(home, { recursive: true, force: true }); }
  return dir;
}

/** The prefix of the previous generation. The one place that knows where it comes from. */
async function locate(root, dir) {
  const given = process.env.LITH_BOOTSTRAP;
  if (!given) {
    const { digest } = JSON.parse(readFileSync(join(root, NAMED), "utf8")), prefix = join(dir, "fetched", String(digest).replace(":", "-"));
    return existsSync(prefix) ? prefix : await fetchPrevious(root, prefix, ["--all"]);
  }
  const path = resolve(given), stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) throw new NoPrevious(`LITH_BOOTSTRAP=${given} does not exist`);
  if (stat.isDirectory()) return path;
  const home = join(dir, "installed"), record = join(home, "bundle.json");
  const bundle = JSON.stringify([path, stat.size, stat.mtimeMs]);
  const have = existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : {};
  if (have.bundle === bundle && existsSync(join(have.prefix, "bin/lith" + EXE))) return have.prefix;
  const triple = rustTriple(process.platform, process.arch);
  const { prefix } = await toolchain(toolchainIO, { home, cwd: dir, triple, env: name => name === "LITH_LLVM" ? process.env.LITH_LLVM : undefined }, ["import", path]);
  writeFileSync(record, JSON.stringify({ bundle, prefix }));
  return prefix;
}

/**
 * What to say at the start of a build from the toolchain that LITH_BOOTSTRAP names, or undefined. The checkout can need what only the
 * pinned release has, and the build then fails far from the cause. The age of a development build is not known.
 */
export function startsFromOlder({ version, commit }, pinned) {
  const order = compareVersions(version, pinned);
  if (order === undefined) return `LITH_BOOTSTRAP names ${version === "dev" ? "a development build" : version} of the commit ${commit.slice(0, 12)}; ${NAMED} pins ${pinned}. If that is newer, the build can fail for what is missing in the other`;
  return order < 0 ? `LITH_BOOTSTRAP names ${version}, which is older than ${pinned}, the version that ${NAMED} pins. The build can fail for what is missing in it` : undefined;
}

/**
 * { exe, home, runtime, builtBy }: the compiler, the LITH_HOME to run it with, the sources of its runtime, and what release.json of a release
 * says of it. `home` is the previous prefix, but with clang and lld from `prefix`, which link on this machine, and with the LLVM bindings of
 * this checkout: they are part of what is compiled and may use what only the toolchain's own copy may.
 */
export async function previousGeneration(root, prefix) {
  const dir = join(root, "out/bootstrap");
  mkdirSync(dir, { recursive: true });
  const from = await locate(root, dir);
  const exe = join(from, "bin/lith" + EXE), said = join(from, RELEASE_FILE);
  for (const file of [exe, said]) if (!existsSync(file)) throw new NoPrevious(`${from} is no toolchain that can build the compiler: it has no ${file}`);
  const { version, source } = JSON.parse(readFileSync(said, "utf8"));
  if (!isCommit(source.commit)) throw new NoPrevious(`${from} was built from a runtime that is in no commit, so its sources cannot be found again. Commit the changes in crates/ and build it again`);
  const older = process.env.LITH_BOOTSTRAP ? startsFromOlder({ version, commit: source.commit }, JSON.parse(readFileSync(join(root, NAMED), "utf8")).version) : undefined;
  if (older) console.error(older);
  const builtBy = version === "dev" ? "a development build that was not published"
    : { version, ...(process.env.LITH_BOOTSTRAP ? {} : { digest: JSON.parse(readFileSync(join(root, NAMED), "utf8")).digest }) };
  const key = createHash("sha256").update(readFileSync(exe)).update(source.commit).digest("hex").slice(0, 16);
  const home = join(dir, key, "prefix"), runtime = join(dir, key, "runtime");
  if (!existsSync(runtime)) {
    mkdirSync(join(dir, key), { recursive: true });
    const temp = mkdtempSync(join(dir, key, "runtime-"));
    try {
      checkoutRuntime(root, source, temp);
      try { renameSync(temp, runtime); } catch (e) { if (!existsSync(runtime)) throw e; } // another build was first
    } finally { rmSync(temp, { recursive: true, force: true }); }
  }
  const entries = path => existsSync(path) ? readdirSync(path) : [];
  const links = new Map();
  const add = (base, part, wanted) => { for (const name of entries(join(base, part))) if (wanted(name)) links.set(join(part, name), join(base, part, name)); };
  // The linker of this prefix. What else was a program of that generation, it still starts
  const own = "lith" + EXE;
  add(prefix, "bin", name => name !== own);
  add(from, "bin", name => name === own || !links.has(join("bin", name)));
  // The libLLVM that the previous compiler was made for, when it has one
  const llvm = libLlvmNames(process.platform).some(name => existsSync(join(from, "lib", name))) ? from : prefix;
  add(llvm, "lib", name => name !== "lith");
  add(from, "lib/lith", name => name !== "llvm");
  for (const [path, target] of links) publishLink(target, join(home, path));
  publishLink(join(root, "packages/llvm"), join(home, "lib/lith/llvm"));
  return { exe, home, runtime, builtBy };
}

if (import.meta.main) {
  const to = process.argv[2];
  if (!to || existsSync(to)) throw Error("usage: node tools/build/previous.mjs <new directory>");
  console.log(await fetchPrevious(resolve(import.meta.dirname, "../.."), resolve(to)));
}
