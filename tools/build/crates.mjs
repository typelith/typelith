// The crates `typelith` and `typelith-macros` for crates.io: what a native module outside this repository is written with. The repository keeps
// its crates; here `lith`, the kernel of `lith-core` and `lith-abi` become the modules of one, without the runtime and without the exports of
// the system modules.
//
//   node tools/build/crates.mjs pack [--version <v>] [--out <directory>]      writes <directory>/typelith-macros-<v>.crate and typelith-<v>.crate and
//                                                                              prints their paths in the order of upload. Both were compiled as packed.
//   node tools/build/crates.mjs compare <published version> [--from <directory>]   packs this checkout under that version and compares it with what is
//                                                                              published (or with the .crate files in the directory). Prints
//                                                                              "same" or the files that differ. Exit code 0 same, 3 different.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = resolve(import.meta.dirname, "../..");
/** In the order of upload: the second depends on the first. */
export const CRATES = ["typelith-macros", "typelith"];
const LIMIT = 10 << 20;
/** The features of `lith` and `lith-core` that a native module has. They are always on, so the published manifest has none. */
const FEATURES = new Set(["rt", "tokio"]);
/** What of lith-core a native module needs: these modules, at the root of the crate as they are at the root of lith-core. */
const CORE = ["exec", "kernel", "post", "sab", "shared_memory"];

const read = path => readFileSync(join(ROOT, path), "utf8");

/** Whether the condition of a `#[cfg]` holds: false only if it cannot, for what depends on the target. */
export function cfg(text) {
  const tokens = text.match(/"[^"]*"|\w+|[(),=]/g) ?? [];
  let at = 0;
  // true, false, or undefined for "depends"
  const value = () => {
    const name = tokens[at++];
    if (tokens[at] === "(") {
      at++;
      const parts = [];
      while (tokens[at] !== ")") {
        if (at >= tokens.length) throw Error("cfg(" + text + ")");
        if (tokens[at] === ",") at++;
        else parts.push(value());
      }
      at++;
      if (name === "not") return parts[0] === undefined ? undefined : !parts[0];
      const decides = name === "any";
      return parts.includes(decides) ? decides : parts.includes(undefined) ? undefined : !decides;
    }
    if (tokens[at] === "=") {
      const wanted = tokens[at + 1].slice(1, -1);
      at += 2;
      return name === "feature" ? FEATURES.has(wanted) : undefined;
    }
    return name === "test" || name.startsWith("lith_") ? false : undefined;
  };
  return value() !== false;
}

/** The source file of a module and those of the modules in it, except what is only for other features or for tests. */
export function moduleFiles(file, files = []) {
  files.push(file);
  const text = readFileSync(file, "utf8"), own = file.endsWith("/mod.rs") || file.endsWith("/lib.rs");
  const dir = own ? dirname(file) : file.slice(0, -3);
  for (const [, attributes, name] of text.matchAll(/^((?:[ \t]*#\[[^\n]*\]\s*\n|[ \t]*\/\/[^\n]*\n)*)[ \t]*(?:pub(?:\([^)]*\))? )?mod (\w+);/gm)) {
    if (![...attributes.matchAll(/#\[cfg\((.*)\)\]/g)].every(([, condition]) => cfg(condition))) continue;
    const path = attributes.match(/#\[path = "([^"]+)"\]/)?.[1];
    const found = path === undefined ? [join(dir, name + ".rs"), join(dir, name, "mod.rs")].find(existsSync) : join(dirname(file), path);
    if (found === undefined) throw Error(file + ": no file for mod " + name);
    moduleFiles(found, files);
  }
  for (const [, name] of text.matchAll(/\binclude(?:_str|_bytes)?!\("([^"]+)"\)/g)) {
    const found = join(dirname(file), name);
    if (!files.includes(found)) files.push(found);
  }
  return files;
}

function metadata() {
  const { packages } = JSON.parse(execFileSync("cargo", ["metadata", "--no-deps", "--locked", "--format-version", "1"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 }));
  return name => packages.find(p => p.name === name) ?? (() => { throw Error("no crate " + name); })();
}

/** The dependencies of `crate` with FEATURES that `sources` name, as lines of a manifest by target. */
function dependencies(crate, sources, into = new Map()) {
  const on = new Set(), enabled = new Set(), extra = new Map();
  const enable = feature => {
    if (on.has(feature)) return;
    on.add(feature);
    for (const item of crate.features[feature] ?? []) {
      const [name, theirs] = item.replace(/^dep:/, "").split("/");
      if (theirs === undefined) { if (item.startsWith("dep:")) enabled.add(name); else enable(item); }
      else if (!name.endsWith("?")) { enabled.add(name); extra.set(name, [...extra.get(name) ?? [], theirs]); }
    }
  };
  for (const feature of FEATURES) enable(feature);
  for (const d of crate.dependencies) {
    if (d.kind !== null || d.path !== undefined || d.optional && !enabled.has(d.name)) continue;
    if (!new RegExp("\\b" + d.name.replaceAll("-", "_") + "(?:::|!)").test(sources)) continue;
    const features = [...new Set([...d.features, ...extra.get(d.name) ?? []])].sort();
    const line = `${d.name} = { version = ${JSON.stringify(d.req.replace(/^\^/, ""))}${d.uses_default_features ? "" : ", default-features = false"}`
      + `${features.length ? ", features = " + JSON.stringify(features) : ""} }`;
    const target = d.target === null ? "[dependencies]" : `[target.'${d.target}'.dependencies]`;
    into.set(target, new Set([...into.get(target) ?? [], line]));
  }
  return into;
}

const manifest = (name, lib, version, description, tables) => `[package]
name = "${name}"
version = "${version}"
edition = "2021"
rust-version = "${RUST_VERSION}"
description = "${description}"
license = "MPL-2.0"
repository = "https://github.com/typelith/typelith"
documentation = "https://docs.rs/${name}"
keywords = ["typelith", "typescript", "native", "ffi"]
categories = ["development-tools::ffi"]

[lib]
name = "${lib}"
${tables}`;
/** The oldest Rust that compiles them; the test of the packed crates builds with it. */
export const RUST_VERSION = "1.88";

function without(text, part) {
  if (text.split(part).length !== 2) throw Error("not once in the sources: " + part);
  return text.replace(part, "");
}

/** The sources of both crates in `dir`, a workspace of their own. */
export function stage(dir, version) {
  const find = metadata();
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const copy = (from, to) => put(to, readFileSync(from));
  put("Cargo.toml", `[workspace]\nresolver = "2"\nmembers = ${JSON.stringify(CRATES)}\n`);
  // The versions this repository is tested with; Cargo leaves out what is not needed
  copy(join(ROOT, "Cargo.lock"), "Cargo.lock");
  copy(join(ROOT, "rust-toolchain.toml"), "rust-toolchain.toml");
  for (const crate of CRATES) {
    copy(join(ROOT, "LICENSE"), crate + "/LICENSE");
    copy(join(ROOT, "crates/lith/publish", crate + ".md"), crate + "/README.md");
  }

  const macros = join(ROOT, "crates/lith-macros/src");
  const shared = '#[path = "../../lith-abi/manifest_asm.rs"]\n';
  let sources = "";
  for (const file of moduleFiles(join(macros, "lib.rs"))) {
    let text = readFileSync(file, "utf8");
    if (relative(macros, file) === "lib.rs") text = without(text, shared);
    sources += text;
    put("typelith-macros/src/" + (file.endsWith("/manifest_asm.rs") ? "manifest_asm.rs" : relative(macros, file)), text);
  }
  put("typelith-macros/Cargo.toml", manifest("typelith-macros", "lith_macros", version, "Procedural macros of the crate typelith",
    "proc-macro = true\n\n" + tables(dependencies(find("lith-macros"), sources))));

  const lith = join(ROOT, "crates/lith/src"), core = join(ROOT, "crates/lith-core/src"), abi = join(ROOT, "crates/lith-abi");
  sources = "";
  const module = (file, to) => {
    // The one path that a crate of its own has and a module has not
    const text = readFileSync(file, "utf8").replace(/\blith_abi\b/g, "crate::lith_abi");
    sources += text;
    put("typelith/src/" + to, text);
  };
  for (const file of moduleFiles(join(lith, "lib.rs"))) if (file !== join(lith, "lib.rs")) module(file, relative(lith, file));
  for (const name of CORE) for (const file of moduleFiles([join(core, name + ".rs"), join(core, name, "mod.rs")].find(existsSync))) module(file, relative(core, file));
  // The hash of the ABI is that of these files: not a byte may change
  for (const name of ["types.rs", "abi.gen.rs", "entries.rs", "jit.rs"]) copy(join(abi, "src", name), "typelith/src/lith_abi/" + name);
  put("typelith/src/lith_abi/mod.rs", without(read("crates/lith-abi/src/lib.rs"), "#![no_std]\n"));
  for (const name of ["manifest.rs", "manifest_asm.rs", "artifacts.rs", "entries-escape.txt"]) copy(join(abi, name), "typelith/" + name);
  const main = "fn main() {\n";
  const build = read("crates/lith-abi/build.rs");
  if (build.split(main).length !== 2) throw Error("lith-abi/build.rs has no fn main() {");
  put("typelith/build.rs", build.replaceAll('include!("src/', 'include!("src/lith_abi/').replace(main,
    main + [...FEATURES].map(f => `    println!("cargo:rustc-cfg=feature=\\"${f}\\"");\n`).join("")));

  // The kernel is where unsafe code belongs; src/rt forbids it for itself
  const text = without(without(read("crates/lith/src/lib.rs"), "#![forbid(unsafe_code)]\n"),
    '#[cfg(all(feature = "rt", not(feature = "runtime")))]\nlith_core::manifest_library!();\n');
  sources += text;
  put("typelith/src/lib.rs", text.trimEnd() + `

// Crates of their own in the repository, and named as such by the code.
extern crate self as lith_core;
#[doc(hidden)]
#[macro_use]
pub mod lith_abi;
// By its name alone, for which it has to come after the module: Rust takes no path to a macro that another one wrote
manifest_library!();
${CORE.map(name => `#[doc(hidden)]\npub mod ${name};\n`).join("")}#[doc(hidden)]
pub use post::lith_post;
`);
  const needed = dependencies(find("lith"), sources, dependencies(find("lith-core"), sources));
  needed.get("[dependencies]").add(`lith-macros = { package = "typelith-macros", version = "=${version}", path = "../typelith-macros" }`);
  put("typelith/Cargo.toml", manifest("typelith", "lith", version, "Write native modules in Rust for programs compiled with Typelith", "\n" + tables(needed) + `
[lints.rust]
# The code also belongs to the toolchain, where it has more features
unexpected_cfgs = "allow"
dead_code = "allow"
unused_imports = "allow"
`));
}

const tables = map => [...map].sort(([a], [b]) => a < b ? -1 : 1).map(([table, lines]) => table + "\n" + [...lines].sort().join("\n") + "\n").join("\n");

/** The files of a .crate by name, without what Cargo adds about the place it was packed in. */
function contents(file) {
  const dir = mkdtempSync(join(tmpdir(), "typelith-crate-"));
  try {
    execFileSync("tar", ["-xzf", file, "-C", dir]);
    const [top] = readdirSync(dir), files = new Map();
    for (const name of readdirSync(join(dir, top), { recursive: true })) {
      if (name === ".cargo_vcs_info.json" || name === "Cargo.lock" || !statSync(join(dir, top, name)).isFile()) continue;
      files.set(name, readFileSync(join(dir, top, name)));
    }
    return files;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function differences(ours, theirs) {
  const a = contents(ours), b = contents(theirs);
  return [...new Set([...a.keys(), ...b.keys()])].sort().filter(name => !a.has(name) || !b.has(name) || !a.get(name).equals(b.get(name)));
}

export function pack(version, out, verify = true) {
  const dir = mkdtempSync(join(tmpdir(), "typelith-crates-"));
  try {
    stage(dir, version);
    const target = join(dir, "target");
    // Outside the checkout, from the packed files alone, and `typelith` against the packed `typelith-macros`
    execFileSync("cargo", ["package", "--workspace", "--allow-dirty", ...(verify ? [] : ["--no-verify"])], { cwd: dir, stdio: ["ignore", 2, 2], env: { ...process.env, CARGO_TARGET_DIR: target } });
    mkdirSync(out, { recursive: true });
    return CRATES.map(name => {
      const file = `${name}-${version}.crate`, packed = join(target, "package", file), size = statSync(packed).size;
      if (size > LIMIT) throw Error(`${file} has ${size} bytes, more than crates.io takes`);
      copyFileSync(packed, join(out, file));
      return join(out, file);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function published(name, version, dir) {
  const response = await fetch(`https://static.crates.io/crates/${name}/${name}-${version}.crate`);
  if (!response.ok) throw Error(`${name} ${version}: ${response.status} from crates.io`);
  const file = join(dir, `${name}-${version}.crate`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

if (import.meta.main) {
  const { positionals: [command, wanted], values } = parseArgs({ allowPositionals: true, options: { version: { type: "string" }, out: { type: "string" }, from: { type: "string" } } });
  if (command === "pack" && wanted === undefined) {
    const version = values.version ?? metadata()("lith").version;
    for (const file of pack(version, resolve(values.out ?? join(ROOT, "out/crates")))) console.log(file);
  } else if (command === "compare" && wanted !== undefined) {
    const dir = mkdtempSync(join(tmpdir(), "typelith-compare-"));
    try {
      let different = 0;
      for (const [n, ours] of pack(wanted, join(dir, "ours"), false).entries()) {
        const theirs = values.from === undefined ? await published(CRATES[n], wanted, dir) : join(resolve(values.from), `${CRATES[n]}-${wanted}.crate`);
        for (const name of differences(ours, theirs)) { console.log(CRATES[n] + "/" + name); different++; }
      }
      if (different === 0) console.log("same");
      process.exitCode = different === 0 ? 0 : 3;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } else {
    console.error("expected: pack [--version <v>] [--out <directory>], or compare <published version> [--from <directory>]");
    process.exitCode = 2;
  }
}
