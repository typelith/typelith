// The compile cache that a toolchain comes with (<prefix>/lib/lith/cache, docs/toolchain/native-toolchain.md): the lith of the release builds the
// programs below from its own files with an empty cache, and the macro programs in that cache are packed. What is in it follows from what the
// programs use. A second round, as another user at another place, has to compile no macro.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const JSON_CALL = 'interface P { name: string }\nconsole.log(JSON.parse<P>(\'{"name":"a"}\').name);\n';
const FFI_CALL = 'import { dlopen } from "lith:ffi";\nconst open = (path: string): number => dlopen(path, { f: { arguments: ["int32"], return: "int32" } }).functions.f(1);\nif (Math.random() > 2) open("");\n';
const QUICKJS_CALL = 'import { QuickJS } from "lith:quickjs";\nconsole.log(new QuickJS().evaluate<number>("1 + 1"));\n';

/** Each set of macro files is a program of its own. `lith:serde` and typed JSON have one macro file. */
export const GROUPS = [
  { name: "library", programs: { json: JSON_CALL, ffi: FFI_CALL, "json-ffi": FFI_CALL + JSON_CALL, quickjs: QUICKJS_CALL } },
];

const MACROS = "lith-tier0/v3/cur/macro";
/** Where the entries of the cache are in a toolchain. */
export const SHIPPED = "lib/lith/cache/" + MACROS;

/** Compiles `text` with the toolchain `prefix`, up to the objects: this machine need not be able to link a program. Gives how its macro programs came in: "cold" was compiled, "warm" was loaded. */
function build(prefix, home, name, text) {
  const dir = join(home, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"name":"app","type":"module"}');
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: join(prefix, "lib/lith/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] }, files: ["main.ts"] }));
  writeFileSync(join(dir, "main.ts"), text);
  const env = { ...process.env, HOME: home, LITH_HOME: prefix, LITH_CACHE_DIR: join(home, "cache"), LITH_TIMING: "1", LITH_LLVM: undefined, LITH_VERIFY: undefined };
  const { status, stderr, error } = spawnSync(join(prefix, "bin", process.platform === "win32" ? "lith.exe" : "lith"), ["build", "main.ts", "--emit", "obj", "-o", join(dir, "objects")], { cwd: dir, env, encoding: "utf8", maxBuffer: 1 << 28 });
  if (status !== 0) throw error ?? Error(`the program ${name} for the cache of the toolchain does not build:\n${stderr}`);
  return [...stderr.matchAll(/^macro timing \((cold|warm)\)/gm)].map(m => m[1]);
}

/**
 * The files of the cache for the release with `files` ({ path, from, executable }) and the LLVM in the directory `llvm`, as { path, from }; they are
 * below `temp`. Fails when what one installation made does not serve another one.
 */
export function shippedCache(files, llvm, temp, groups = GROUPS) {
  const programs = groups.flatMap(group => Object.entries(group.programs)), first = join(temp, "maker/toolchain"), second = join(temp, "user/of/another/place/toolchain");
  // Copies: a link would lead the compiler to the checkout, which has more files than the release
  for (const { path, from, executable } of files) {
    const to = join(first, path);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    chmodSync(to, executable ? 0o755 : 0o644);
  }
  for (const part of ["bin", "lib"]) for (const name of readdirSync(join(llvm, part))) if (!existsSync(join(first, part, name))) symlinkSync(join(llvm, part, name), join(first, part, name));
  const maker = join(temp, "maker/home"), made = join(maker, "cache", MACROS);
  for (const [name, text] of programs) build(first, maker, name, text);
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
  for (const [name, text] of programs) {
    const came = build(second, join(temp, "user/home"), name, text);
    if (came.length !== 1 || came[0] !== "warm") throw Error(`the cache of the toolchain does not serve the program ${name}: its macros were ${came.join(", ") || "not used"}`);
  }
  return entries.map(from => { const path = SHIPPED + from.slice(made.length).replaceAll("\\", "/"); return { path, from: join(second, path) }; });
}
