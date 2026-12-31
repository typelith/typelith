// The compile cache that a toolchain comes with (<prefix>/lib/lith/cache, docs/toolchain/native-toolchain.md): the lith of the release builds the
// programs of shipped-cache.json from its own files with an empty cache, and the macro programs in that cache are packed. What is in it follows from what the
// programs use. A second round, as another user at another place, has to compile no macro.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { unpack } from "./npm-pack.mjs";

/**
 * The programs, each { entry, source, packages, compilerOptions, lith }; `packages`: what it installs. A macro program has all macros of the library
 * and those of the packages in use, so `packed` has one program for each set of packages. `checked` are others that the same macro programs
 * have to serve. They are data, so that naming a package does not make it an input of every test that starts from `lith` (tools/gates/inputs.mjs).
 */
const PROGRAMS = JSON.parse(readFileSync(join(import.meta.dirname, "shipped-cache.json"), "utf8"));
/** For the programs with messages: a catalogue that translates none. */
const CATALOG = 'msgid ""\nmsgstr ""\n"Language: de\\n"\n';

const MACROS = "lith-tier0/v3/cur/macro";
/** Where the entries of the cache are in a toolchain. */
export const SHIPPED = "lib/lith/cache/" + MACROS;

/** Compiles a program with the toolchain `prefix`, up to the objects: this machine need not be able to link a program. Gives how its macro programs came in: "cold" was compiled, "warm" was loaded. */
function build(prefix, home, name, { entry, source, packages = [], compilerOptions, lith }, tarballs) {
  const dir = join(home, name);
  const write = (path, data) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), data); };
  write("package.json", JSON.stringify({ name: "app", type: "module", lith }));
  write("tsconfig.json", JSON.stringify({ extends: join(prefix, "lib/lith/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], ...compilerOptions }, files: [entry] }));
  write(entry, source);
  if (lith?.i18n) write("locales/de.po", CATALOG);
  // As npm installs them, but without what they need of others: only their use in Node needs that
  for (const each of packages) for (const [path, data] of unpack(readFileSync(tarballs.get(each)))) write(join("node_modules", each, path), data);
  const env = { ...process.env, HOME: home, LITH_HOME: prefix, LITH_CACHE_DIR: join(home, "cache"), LITH_TIMING: "1", LITH_LLVM: undefined, LITH_VERIFY: undefined };
  const { status, stderr, error } = spawnSync(join(prefix, "bin", process.platform === "win32" ? "lith.exe" : "lith"), ["build", entry, "--emit", "obj", "-o", join(dir, "objects")], { cwd: dir, env, encoding: "utf8", maxBuffer: 1 << 28 });
  if (status !== 0) throw error ?? Error(`the program ${name} for the cache of the toolchain does not build:\n${stderr}`);
  return [...stderr.matchAll(/^macro timing \((cold|warm)\)/gm)].map(m => m[1]);
}

/**
 * The files of the cache for the release with `files` ({ path, from, executable }) and the LLVM in the directory `llvm`, as { path, from }; they are
 * below `temp`. `tarballs`: the npm packages of this checkout, a map name -> file; their version is not part of a key. Fails when what one installation made does not serve another one.
 */
export function shippedCache(files, llvm, temp, tarballs, { packed, checked } = PROGRAMS) {
  const first = join(temp, "maker/toolchain"), second = join(temp, "user/of/another/place/toolchain");
  // Copies: a link would lead the compiler to the checkout, which has more files than the release
  for (const { path, from, executable } of files) {
    const to = join(first, path);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    chmodSync(to, executable ? 0o755 : 0o644);
  }
  for (const part of ["bin", "lib"]) for (const name of readdirSync(join(llvm, part))) if (!existsSync(join(first, part, name))) symlinkSync(join(llvm, part, name), join(first, part, name));
  const maker = join(temp, "maker/home"), made = join(maker, "cache", MACROS);
  for (const [name, program] of Object.entries(packed)) build(first, maker, name, program, tarballs);
  const entries = readdirSync(made, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
  if (!entries.length) throw Error("the programs for the cache of the toolchain use no macro");
  for (const from of entries) {
    const to = join(first, SHIPPED, from.slice(made.length + 1));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    chmodSync(to, 0o644); // a user's own are closed to others
  }
  mkdirSync(dirname(second), { recursive: true });
  renameSync(first, second);
  for (const [name, program] of Object.entries({ ...packed, ...checked })) {
    const came = build(second, join(temp, "user/home"), name, program, tarballs);
    if (came.length !== 1 || came[0] !== "warm") throw Error(`the cache of the toolchain does not serve the program ${name}: its macros were ${came.join(", ") || "not used"}`);
  }
  return entries.map(from => { const path = SHIPPED + from.slice(made.length).replaceAll("\\", "/"); return { path, from: join(second, path) }; });
}
