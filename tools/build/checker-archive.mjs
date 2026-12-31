// The archive that the native compiler is linked with instead of the shards: the runtime and the TypeScript checker
// (crates/lith-checker over tsrs). It stays out of the prefix, because no program of a user may carry it.
//
//   node tools/build/checker-archive.mjs      builds what is missing or out of date and prints the path
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { archiveStampPath } from "../../packages/compiler/src/driver/toolchain/archive.ts";
import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";
import { archiveBuild, archiveLicenses, archiveSources, CHECKER_CRATE, fileHash, linuxArchive, stampArchive } from "./liblith-cas.mjs";
import { contentHash, sourceFiles, sourceHash } from "./native-stamp.mjs";
import { linkUnwindTables } from "./unwind-tables.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const triple = rustTriple(process.platform, process.arch);
export const NAME = process.platform === "win32" ? "lith_checker.lib" : "liblith_checker.a";
const FILES = [NAME, NAME + ".stamp.json", "liblith.symbols.bin", "licenses.json"];
// What tsrs asks to be passed on: our copy, theirs
const LICENSES = { "tsrs-LICENSE.txt": "LICENSE", "tsrs-NOTICE.txt": "NOTICE", "Go-LICENSE.txt": "licenses/Go-LICENSE" };

/** Puts the sources of the checker in out/tsrs, from the network when they are not there. Throws when there are changes in it that are not in
 * the patch: they would be in no hash. */
export function prepareChecker(root = ROOT) {
  execFileSync("bash", ["tsrs/prepare.sh"], { cwd: root, stdio: ["ignore", 2, 2] });
}

/** The checker's side of an archive: its crate, the pin and patch of tsrs, and how it is compiled. */
export const checkerHash = root => sourceHash(root, ["tools/build/checker-archive.mjs", "tools/build/liblith-cas.mjs", "tools/build/unwind-tables.mjs", "rust-toolchain.toml", "tsrs/prepare.sh", "tsrs/typelith.patch"], [CHECKER_CRATE, ".cargo"]);

/** What decides the archive */
function inputs(root, glibc) {
  prepareChecker(root);
  return { runtime: archiveSources(root), glibc, checker: checkerHash(root) };
}

/** What stamp.json says of the archive in `dir` that was made of `want`. */
const stampOf = (dir, want) => JSON.stringify({ ...want, files: Object.fromEntries(FILES.filter(file => existsSync(join(dir, file))).map(file => [file, fileHash(join(dir, file))])) });
const isStamped = (dir, want) => existsSync(join(dir, "stamp.json")) && existsSync(join(dir, NAME)) && readFileSync(join(dir, "stamp.json"), "utf8") === stampOf(dir, want);

/** The path of the archive, built when it is not that of the checkout `root`. With a glibc in the manifest of `prefix` it is built against the
 * same sysroot as the shards there. */
export function checkerArchive(prefix, root = ROOT) {
  const dir = join(root, "out/checker", triple), archive = join(dir, NAME), stamp = join(dir, "stamp.json");
  const manifest = join(prefix, "lib/lith", triple, "manifest.json");
  const glibc = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).glibc : undefined;
  const want = inputs(root, glibc);
  const text = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  for (const [copy, theirs] of Object.entries(LICENSES))
    if (text(join(root, CHECKER_CRATE, "licenses", copy)) !== text(join(root, "out/tsrs", theirs)))
      throw Error(`${CHECKER_CRATE}/licenses/${copy} is not out/tsrs/${theirs}: copy it, and see whether [package.metadata.licenses] still names everything`);
  if (FILES.every(file => existsSync(join(dir, file))) && isStamped(dir, want)) return archive;

  rmSync(stamp, { force: true });
  process.chdir(root); // archiveBuild takes the paths it hides from there
  const { args, env } = archiveBuild(triple, glibc && linuxArchive(triple, prefix));
  const crate = join(root, CHECKER_CRATE);
  execFileSync("cargo", ["build", "--lib", ...args], { cwd: crate, env, stdio: ["ignore", 2, 2] });
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(env.CARGO_TARGET_DIR, triple, "lith", NAME), archive + ".new");
  renameSync(archive + ".new", archive);
  archiveLicenses(triple, archive, ["--lib", ...args], { root: crate, env, glibc });
  // Only now, for the licences know an object by the bytes that Cargo gave it
  const bytes = readFileSync(archive);
  linkUnwindTables(bytes);
  writeFileSync(archive, bytes);
  stampArchive(archive, want.runtime, bytes, glibc);
  if (JSON.stringify(inputs(root, glibc)) !== JSON.stringify(want)) throw Error("the sources of the checker archive changed during the build; run it again");
  writeFileAtomicSync(stamp, stampOf(dir, want), 0o644);
  return archive;
}

/**
 * The same archive for stage 1: the checker of this checkout over the runtime of the previous generation, whose crates are in `runtime`
 * (tools/build/previous.mjs). Only the compiler that is linked with it leaves the machine it is built on, never this archive.
 */
export function stage1Archive(runtime) {
  // Kept by what it is made of, not by who built it: a build over the same runtime sources finds it, on this machine or in a cache
  const kept = join(ROOT, "out/checker/stage1", triple);
  const want = { runtime: contentHash(runtime, sourceFiles(runtime, ["Cargo.toml", "Cargo.lock"], ["crates"], undefined, [CHECKER_CRATE])), checker: checkerHash(ROOT) };
  if (isStamped(kept, want)) return join(kept, NAME);
  prepareChecker();
  const root = join(runtime, CHECKER_CRATE);
  // With their times, so that Cargo compiles what changed
  rmSync(root, { recursive: true, force: true });
  cpSync(join(ROOT, CHECKER_CRATE), root, { recursive: true, preserveTimestamps: true, filter: file => basename(file) !== "target" });
  if (!existsSync(join(runtime, "out/tsrs"))) {
    mkdirSync(join(runtime, "out"), { recursive: true });
    symlinkSync(join(ROOT, "out/tsrs"), join(runtime, "out/tsrs"), "junction");
  }
  process.chdir(runtime); // archiveBuild takes the paths it hides from there
  const { args, env } = archiveBuild(triple);
  env.CARGO_TARGET_DIR = join(ROOT, "out/bootstrap/target");
  // The lock file belongs to the runtime of this checkout. Cargo keeps what it pins and adds what only the previous runtime needs.
  const loose = ["--lib", ...args.filter(arg => arg !== "--locked")];
  execFileSync("cargo", ["build", ...loose], { cwd: root, env, stdio: ["ignore", 2, 2] });
  process.chdir(ROOT);
  const archive = join(env.CARGO_TARGET_DIR, triple, "lith", NAME);
  archiveLicenses(triple, archive, loose, { root, env });
  rmSync(archiveStampPath(archive)); // it names the runtime of this checkout
  rmSync(kept, { recursive: true, force: true });
  mkdirSync(kept, { recursive: true });
  for (const file of FILES) if (existsSync(join(dirname(archive), file))) copyFileSync(join(dirname(archive), file), join(kept, file));
  writeFileAtomicSync(join(kept, "stamp.json"), stampOf(kept, want), 0o644);
  return join(kept, NAME);
}

/**
 * An archive with the checker of this checkout, for what reads only the declarations of its modules: the one that stage 1 was linked
 * with, over the runtime of the previous generation. Undefined when there is none.
 */
export function declaringArchive(root = ROOT) {
  const kept = join(root, "out/checker/stage1", triple), stamp = join(kept, "stamp.json");
  if (!existsSync(stamp)) return undefined;
  const { runtime, checker } = JSON.parse(readFileSync(stamp, "utf8"));
  return checker === checkerHash(root) && isStamped(kept, { runtime, checker }) ? join(kept, NAME) : undefined;
}

if (import.meta.main) console.log(checkerArchive(join(ROOT, "out/toolchain", triple)));
