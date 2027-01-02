// The crates `typelith` and `typelith-macros` for crates.io. `typelith` is the whole runtime: a project that depends on it builds, with Cargo
// alone, the archive its programs are linked with, and puts its own code and crates into it. The feature `lapis` adds the UI.
//
// The repository has the same as many crates. Here each becomes a module of one, `crate::lith_core` for `lith-core`, and `lith` its root. The
// files keep their places below crates/, so what they say of each other by path stays true. Changed are the names of crates in paths, the
// conditions on features, and where a build script writes.
//
//   node tools/build/crates.mjs <directory> [--version <v>]
//
// writes the .crate files and set.json, [{ name, version, file }] in the order of upload.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { prepareQuickjs } from "./quickjs.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
/** In the order of upload: the second depends on the first. */
export const CRATES = ["typelith-macros", "typelith"];
const LIMIT = 10 << 20;
/** What the archive of a toolchain is built from. */
const TOP = "lith-prebuild", MACROS = "lith-macros", MACRO_CRATE = CRATES[0];

const read = path => readFileSync(join(ROOT, path), "utf8");
/** Macros that the build script of lith-abi writes, for which the sources cannot be asked. */
const GENERATED = ["define_layout_version", "manifest_runtime"];

const ident = name => name.replaceAll("-", "_");

function packages() {
  const { packages } = JSON.parse(execFileSync("cargo", ["metadata", "--no-deps", "--locked", "--format-version", "1"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 }));
  return new Map(packages.map(p => [p.name, p]));
}

/** Under which targets something is there: `""` for all, else the text of a `cfg(…)`. */
class Conditions extends Set {
  add(condition) {
    if (this.has("")) return this;
    if (condition === "") this.clear();
    return super.add(condition);
  }
  get text() { return this.size === 0 ? "any()" : this.has("") ? "all()" : this.size === 1 ? [...this][0] : `any(${[...this].sort().join(", ")})`; }
}
const entry = (map, key, make) => map.get(key) ?? (map.set(key, make()), map.get(key));
const both = (a, b) => a === "" || a === b ? b : b === "" ? a : `all(${[a, b].sort().join(", ")})`;

/**
 * What Cargo takes into a build of TOP with `features`, for all targets at once: for each crate of ours its conditions and those of its features,
 * and for each dependency from crates.io, by table of a manifest, the versions and features that ours ask for together.
 */
export function resolveFeatures(all, features) {
  const crates = new Map(), on = new Map(), external = new Map(), weak = [], work = [];
  const enable = (name, feature, condition) => work.push([name, feature, condition]);
  const depend = (name, d, condition, more = []) => {
    const at = both(condition, d.target === null ? "" : d.target.startsWith("cfg(") ? d.target.slice(4, -1) : (() => { throw Error("a target by triple: " + d.target); })());
    if (d.path !== undefined) {
      if (d.name === MACROS) return void entry(crates, d.name, () => new Conditions()).add("");
      enable(d.name, undefined, at);
      if (d.uses_default_features && all.get(d.name).features.default) enable(d.name, "default", at);
      for (const f of [...d.features, ...more]) enable(d.name, f, at);
      return;
    }
    const table = entry(external, (d.kind ?? "") + "|" + at, () => new Map());
    const row = entry(table, d.name, () => ({ versions: new Set(), features: new Set(), defaults: false }));
    row.versions.add(d.req.replace(/^\^/, ""));
    row.defaults ||= d.uses_default_features;
    for (const f of [...d.features, ...more]) row.features.add(f);
  };
  const named = (name, dependency) => all.get(name).dependencies.filter(d => d.kind !== "dev" && d.name === dependency);
  const present = (name, dependency) => entry(on, name, () => new Map()).get("dep:" + dependency);
  enable(TOP, undefined, "");
  for (const feature of features) enable(TOP, feature, "");
  for (;;) {
    const next = work.pop();
    if (next === undefined) {
      // `name?/feature` asks for the feature only if something else asks for the dependency
      const late = weak.filter(w => !w.done && present(w.name, w.dependency));
      if (late.length === 0) return { crates, on, external };
      for (const w of late) {
        w.done = true;
        for (const d of named(w.name, w.dependency)) for (const c of present(w.name, w.dependency)) depend(w.name, d, both(c, w.condition), [w.feature]);
      }
      continue;
    }
    const [name, feature, condition] = next;
    if (!all.has(name)) throw Error("no crate " + name);
    const seen = feature === undefined ? entry(crates, name, () => new Conditions()) : entry(entry(on, name, () => new Map()), feature, () => new Conditions());
    if (seen.has("") || seen.has(condition)) continue;
    seen.add(condition);
    const { dependencies, features: table } = all.get(name);
    if (feature === undefined) { for (const d of dependencies) if (d.kind !== "dev" && !d.optional) depend(name, d, condition); continue; }
    if (feature.startsWith("dep:")) { for (const d of named(name, feature.slice(4))) if (d.optional) depend(name, d, condition); continue; }
    if (table[feature] === undefined) throw Error(`${name} has no feature ${feature}`);
    for (const item of table[feature]) {
      const [, dependency, maybe, theirs] = /^([^/?]+)(\?)?\/(.+)$/.exec(item) ?? [];
      if (dependency === undefined) enable(name, item, condition);
      else if (maybe) weak.push({ name, dependency, feature: theirs, condition });
      else for (const d of named(name, dependency)) {
        if (d.optional) enable(name, "dep:" + dependency, condition);
        depend(name, d, condition, [theirs]);
      }
    }
  }
}

/** The text of a condition that is `plain` without Lapis and `full` with it. */
const gated = (plain = new Conditions(), full = new Conditions()) =>
  plain.text === full.text ? plain.text : plain.size === 0 ? (full.has("") ? 'feature = "lapis"' : `all(feature = "lapis", ${full.text})`)
    : `any(${plain.text}, all(feature = "lapis", ${full.text}))`;

function manifest(name, lib, version, description, rest) {
  return `[package]
name = "${name}"
version = "${version}"
edition = "2021"
description = "${description}"
license = "MPL-2.0"
repository = "https://github.com/typelith/typelith"
documentation = "https://docs.rs/${name}"
keywords = ["typelith", "typescript", "native", "ffi"]
categories = ["development-tools::ffi"]

[lib]
name = "${lib}"
${rest}`;
}

const line = (name, { versions, features, defaults }, optional) => `${name} = { version = ${JSON.stringify([...versions].sort().join(", "))}`
  + `${defaults ? "" : ", default-features = false"}${features.size ? ", features = " + JSON.stringify([...features].sort()) : ""}${optional ? ", optional = true" : ""} }`;

/** The tables of dependencies, and what the feature `lapis` switches on. */
function dependencyTables(plain, full) {
  const major = v => /^[=^]?(0\.\d+|\d+)/.exec(v)?.[1];
  for (const name of new Set([...full.external.values()].flatMap(rows => [...rows.keys()]))) {
    const versions = new Set([...full.external.values()].flatMap(rows => [...rows.get(name)?.versions ?? []]).map(major));
    if (versions.size > 1) throw Error(`the crates use ${name} in versions that one crate cannot have together: ${[...versions].join(", ")}`);
  }
  // What a table for all targets has, one for some of them need not repeat
  const covered = (external, key, name, row) => {
    const [kind, condition] = key.split("|"), wide = external.get(kind + "|")?.get(name);
    return condition !== "" && wide !== undefined && [...row.features].every(f => wide.features.has(f)) && (wide.defaults || !row.defaults);
  };
  const tables = [], lapis = new Set();
  for (const [key, rows] of [...full.external].sort(([a], [b]) => a < b ? -1 : 1)) {
    const [kind, condition] = key.split("|"), lines = [];
    for (const [name, row] of [...rows].sort(([a], [b]) => a < b ? -1 : 1)) {
      if (covered(plain.external, key, name, row)) continue;
      const before = plain.external.get(key)?.get(name);
      if (before === undefined && covered(full.external, key, name, row)) continue;
      if (before === undefined) lapis.add("dep:" + name);
      else for (const f of [...row.features, ...row.defaults ? ["default"] : []]) if (f === "default" ? !before.defaults : !before.features.has(f)) lapis.add(name + "/" + f);
      lines.push(line(name, before === undefined ? row : { ...before, versions: row.versions }, before === undefined));
    }
    if (lines.length) tables.push(`${condition === "" ? "[" : `[target.'cfg(${condition})'.`}${kind === "build" ? "build-dependencies" : "dependencies"}]\n${lines.join("\n")}\n`);
  }
  return { tables: tables.join("\n"), lapis: [...lapis].sort() };
}

/** Files of a crate that its library is compiled from. Examples, integration tests and Java are for the repository. */
const sources = dir => execFileSync("git", ["ls-files", "-z", "--", dir], { cwd: ROOT, encoding: "utf8" }).split("\0")
  .filter(file => file !== "" && !/^(?:tests|examples|benches|publish|android|host|napi|presentation|Cargo\.toml|.*\.md)(?:\/|$)/.test(relative(dir, file).replaceAll("\\", "/")));

/** The sources of both crates in `dir`, a workspace of their own. */
export function stage(dir, version) {
  const all = packages(), plain = resolveFeatures(all, []), full = resolveFeatures(all, ["lapis"]);
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const copy = (from, to) => put(to, readFileSync(from));
  put("Cargo.toml", `[workspace]\nresolver = "2"\nmembers = ${JSON.stringify(CRATES)}\n`);
  // The versions this repository is tested with; Cargo leaves out what is not needed
  copy(join(ROOT, "Cargo.lock"), "Cargo.lock");
  copy(join(ROOT, "rust-toolchain.toml"), "rust-toolchain.toml");
  // `lith init --rust` gives them to the project
  copy(join(ROOT, "rust-toolchain.toml"), "typelith/rust-toolchain.toml");
  copy(join(ROOT, "crates/lith-prebuild/liblith.toml"), "typelith/liblith.toml");
  for (const crate of CRATES) {
    copy(join(ROOT, "LICENSE"), crate + "/LICENSE");
    copy(join(ROOT, "crates/lith/publish", crate + ".md"), crate + "/README.md");
  }

  // The macros have to be a crate of their own: Rust's rule
  for (const file of [...sources("crates/" + MACROS), "crates/lith-abi/manifest_asm.rs"]) copy(join(ROOT, file), `${MACRO_CRATE}/${file}`);
  const used = all.get(MACROS).dependencies.filter(d => d.kind === null);
  put(MACRO_CRATE + "/Cargo.toml", manifest(MACRO_CRATE, "lith_macros", version, "Procedural macros of the crate typelith", `path = "crates/${MACROS}/src/lib.rs"
proc-macro = true

[dependencies]
${used.map(d => line(d.name, { versions: new Set([d.req.replace(/^\^/, "")]), features: new Set(d.features), defaults: d.uses_default_features })).sort().join("\n")}
`));

  const names = [...full.crates.keys()].filter(name => name !== MACROS).sort();
  const dirs = new Map(names.map(name => [name, relative(ROOT, dirname(all.get(name).manifest_path)).replaceAll("\\", "/")]));
  const library = name => relative(ROOT, all.get(name).targets.find(t => t.kind.some(k => k === "lib" || k === "rlib" || k === "staticlib")).src_path).replaceAll("\\", "/");
  const condition = (name, feature) => gated(plain.on.get(name)?.get(feature), full.on.get(name)?.get(feature));
  // A file belongs to the crate that compiles it: lith-core-napi has modules below the directory of lith-core
  const adopted = names.flatMap(name => [...read(library(name)).matchAll(/#\[path = "(\.\.\/[^"]+)\/mod\.rs"\]/g)].map(([, path]) => [join(dirname(library(name)), path) + "/", name]));
  const others = names.filter(name => name !== "lith").map(ident);
  const foreign = new RegExp(`(?<![\\w:$.])(?:::)?(${others.join("|")})::`, "g");
  const whole = new RegExp(`\\buse (${others.join("|")})(?=;| as )`, "g");
  // A module needs no mention to be compiled
  const linked = new RegExp(`^[ \\t]*extern crate (?:${others.join("|")});\n`, "gm");
  const exported = new Map(names.map(name => [name, name === "lith-abi" ? [...GENERATED] : []]));
  const defined = [];

  const rewrite = (file, name) => {
    const own = name === "lith" ? "crate" : "crate::" + ident(name), script = file === dirs.get(name) + "/build.rs";
    let text = read(file);
    const macros = [...text.matchAll(/#\[macro_export[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*macro_rules! *(\w+)/g)].map(([, macro]) => macro);
    exported.get(name).push(...macros);
    if (macros.length) defined.push([file, name]);
    text = text.replace(/\bcrate::/g, own + "::").replace(foreign, "crate::$1::").replace(whole, "use crate::$1").replace(linked, "");
    // `cfg!` in a build script asks about the machine that builds: it gets what Cargo would have told it in the environment
    if (script) text = text.replace(/\bcfg!\(feature = "([^"]+)"\)/g, (_, f) => `std::env::var_os("CARGO_FEATURE_${ident(f).toUpperCase()}").is_some()`)
      .replace(/println!\("cargo:(?:rerun-if-changed|rustc-link-arg-tests)=(?:[^"\\]|\\.)*"(?:, [^;]*?)?\)(?=;)/g, "()").replace("fn main() {", "pub fn main() {")
      .replace(/\bfeature = "([^"]+)"/g, (_, f) => full.on.get(name)?.get(f) === undefined ? "any()" : plain.on.get(name)?.get(f) === undefined ? 'feature = "lapis"' : "all()");
    else text = text.replace(/\bfeature = "([^"]+)"/g, (_, f) => condition(name, f));
    // The repository checks where unsafe code is. Here the macros of the kernel are no longer those of another crate
    text = text.replace(/^#!\[(?:forbid|deny)\(unsafe_code\)\]\n/gm, "").replace(/^pub use lith;\n/gm, "");
    return text.replace(/(env!\("OUT_DIR"\), ")\//g, `$1/${name}/`).replaceAll('env!("CARGO_MANIFEST_DIR")', `concat!(env!("CARGO_MANIFEST_DIR"), "/${dirs.get(name)}")`);
  };
  const texts = new Map();
  for (const name of names) for (const file of sources(dirs.get(name))) {
    const owner = adopted.find(([path]) => file.startsWith(path))?.[1] ?? name;
    if (file.endsWith(".rs")) texts.set(file, { owner, text: rewrite(file, owner) });
    else copy(join(ROOT, file), "typelith/" + file);
  }
  for (const name of names) if (name !== "lith") {
    const file = library(name), macros = exported.get(name);
    texts.get(file).text = texts.get(file).text.replace(/^#!\[(?:no_std|feature\([^\]]*\))\]\n/gm, "")
      + (macros.length ? `\n// #[macro_export] puts them at the root\n#[allow(unused_imports)]\npub use crate::{${[...new Set(macros)].sort().join(", ")}};\n` : "");
  }

  const early = name => ["lith-abi", "lith-core"].indexOf(name) + 1 || (exported.get(name).length ? 3 : 4);
  const root = library("lith"), modules = names.filter(name => name !== "lith").sort((a, b) => early(a) - early(b)).map(name => {
    const where = gated(plain.crates.get(name), full.crates.get(name));
    return `${where === "all()" ? "" : `#[cfg(${where})]\n`}#[doc(hidden)]\n${exported.get(name).length ? "#[macro_use]\n" : ""}#[path = "${relative(dirname(root), library(name)).replaceAll("\\", "/")}"]\npub mod ${ident(name)};\n`;
  });
  const features = names.flatMap(name => [...read(library(name)).matchAll(/^#!\[feature\((.*)\)\]$/gm)].map(m => m[1]));
  const top = texts.get(root), inner = /^(?:\/\/!.*\n|#!\[.*\]\n|\n)*/.exec(top.text)[0];
  top.text = `${inner}#![allow(macro_expanded_macro_exports_accessed_by_absolute_paths)]\n${features.map(f => `#![feature(${f})]\n`).join("")}
// Crates of their own in the repository. First those whose macros the others call.
${modules.join("")}${top.text.slice(inner.length)}`;

  // A macro of another of these crates is called by its name alone: a path to it goes through the globs of the root, where Rust gives up
  // That needs #[macro_use] on each module around the macro
  for (const [file, name] of defined) {
    const src = dirname(library(name));
    for (let at = file.replace(/(?:\/mod)?\.rs$/, ""); dirname(at).length >= src.length && at !== src && file !== library(name); at = dirname(at)) {
      const parent = [dirname(at) + ".rs", dirname(at) + "/mod.rs", library(name)].find(path => texts.has(path)), one = texts.get(parent);
      one.text = one.text.replace(new RegExp(`(?<!#\\[macro_use\\]\n)^(?=(?:pub(?:\\([^)]*\\))? )?mod ${basename(at)};)`, "m"), "#[macro_use]\n");
    }
  }
  const calls = new RegExp(`(?<!\\$)\\bcrate::(${names.map(ident).join("|")})::(\\w+)!`, "g");
  const macros = new Set(names.flatMap(name => exported.get(name).map(macro => ident(name) + "::" + macro)));
  for (const [file, { text, owner }] of texts) put("typelith/" + file, text.replace(calls, (all, name, macro) => !macros.has(name + "::" + macro) ? all : name === ident(owner) ? `crate::${macro}!` : macro + "!"));

  // QuickJS is fetched, not in the repository. Its build script finds it at the same place
  prepareQuickjs(ROOT);
  for (const name of readdirSync(join(ROOT, "out/quickjs"))) if (/^(?:UPSTREAM|LICENSE|.*\.[ch])$/.test(name)) copy(join(ROOT, "out/quickjs", name), "typelith/out/quickjs/" + name);

  const scripts = names.filter(name => texts.has(dirs.get(name) + "/build.rs")).sort((a, b) => (b === "lith-abi") - (a === "lith-abi"));
  put("typelith/build.rs", `// The build scripts of the crates, each in its own directories and with its own features.
${scripts.map(name => `${plain.crates.has(name) ? "" : '#[cfg(feature = "lapis")]\n'}#[path = "${dirs.get(name)}/build.rs"]\nmod ${ident(name)};\n`).join("")}
use std::{env, fs, path::Path};

fn run(name: &str, dir: &str, features: &[(&str, bool)], main: fn()) {
    let (root, out) = (env::var("CARGO_MANIFEST_DIR").unwrap(), env::var("OUT_DIR").unwrap());
    let (home, target) = (Path::new(&root).join(dir), Path::new(&out).join(name));
    fs::create_dir_all(&target).unwrap();
    for (feature, on) in features {
        if *on { env::set_var(feature, "1") } else { env::remove_var(feature) }
    }
    env::set_var("CARGO_MANIFEST_DIR", &home);
    env::set_var("CARGO_PKG_NAME", name);
    env::set_var("OUT_DIR", &target);
    env::set_current_dir(&home).unwrap();
    main();
    env::set_var("CARGO_MANIFEST_DIR", root);
    env::set_var("OUT_DIR", out);
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=crates");
    println!("cargo:rustc-env=CRATES_OF_TYPELITH={}", Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("crates").display());
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap();
    let on = |systems: &[&str]| systems.contains(&os.as_str());
    let _ = &on;
    env::set_var("DEP_LITH_ABI_INCLUDE", Path::new(&env::var("OUT_DIR").unwrap()).join("lith-abi"));
${scripts.map(name => {
    const call = `run("${name}", "${dirs.get(name)}", &[${[...full.on.get(name)?.keys() ?? []].filter(f => !f.startsWith("dep:")).sort()
      .map(f => `("CARGO_FEATURE_${ident(f).toUpperCase()}", ${inScript(plain.on.get(name)?.get(f), full.on.get(name).get(f))})`).join(", ")}], ${ident(name)}::main);`;
    const where = [plain.crates.get(name), full.crates.get(name)], test = inScript(...where);
    return test === "true" ? "    " + call : test === LAPIS ? `    #[cfg(feature = "lapis")]\n    ${call}` : `    if ${test} {\n        ${call}\n    }`;
  }).join("\n")}
}
`);

  const { tables, lapis } = dependencyTables(plain, full);
  put("typelith/Cargo.toml", manifest("typelith", "lith", version, "The runtime of Typelith, to build with your own Rust code for programs written in TypeScript", `path = "${root}"

[features]
# The UI. Without it the runtime is for command line programs.
lapis = ${JSON.stringify(lapis, null, 1).replaceAll("\n ", "\n  ")}

${tables.replace("[dependencies]\n", `[dependencies]\nlith-macros = { package = "${MACRO_CRATE}", version = "=${version}", path = "../${MACRO_CRATE}" }\n`)}
[lints.rust]
# The repository checks the crates as its own. Together they have names that only some of them use
unexpected_cfgs = "allow"
dead_code = "allow"
unused_imports = "allow"
`));
}

const LAPIS = 'cfg!(feature = "lapis")';
/** A condition on the target, for a build script that runs on another machine. */
function inScript(plain, full) {
  const one = conditions => conditions === undefined || conditions.size === 0 ? "false" : conditions.has("") ? "true" : [...conditions].map(c => {
    const systems = [...c.matchAll(/target_os = "(\w+)"/g)].map(m => m[1]), rest = c.replace(/target_os = "\w+"|\b(?:any|unix|windows)\b|[(), ]/g, "");
    if (rest !== "" || c.startsWith("all(")) throw Error("a build script cannot ask for cfg(" + c + ")");
    if (/\bwindows\b/.test(c) && !systems.includes("windows")) systems.push("windows");
    return `on(&[${systems.map(s => `"${s}"`).join(", ")}])`;
  }).join(" || ");
  const [a, b] = [one(plain), one(full)];
  return a === b ? a : a === "false" ? b === "true" ? LAPIS : `cfg!(feature = "lapis") && (${b})` : `(${a}) || cfg!(feature = "lapis") && (${b})`;
}

/** The files of a .crate by name, without what Cargo adds about the place it was packed in. */
export function contents(file) {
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

/** Writes the crates and set.json. What is packed is compiled by who uses it as a user does (tools/ci/crates-try.mjs). */
export function pack(version, out) {
  const dir = mkdtempSync(join(tmpdir(), "typelith-crates-"));
  try {
    stage(dir, version);
    const target = join(dir, "target");
    // Outside the checkout, from the packed files alone, and `typelith` against the packed `typelith-macros`
    execFileSync("cargo", ["package", "--workspace", "--allow-dirty", "--no-verify"], { cwd: dir, stdio: ["ignore", 2, 2], env: { ...process.env, CARGO_TARGET_DIR: target } });
    mkdirSync(out, { recursive: true });
    const set = CRATES.map(name => {
      const file = `${name}-${version}.crate`, packed = join(target, "package", file), size = statSync(packed).size;
      if (size > LIMIT) throw Error(`${file} has ${size} bytes, more than crates.io takes`);
      copyFileSync(packed, join(out, file));
      return { name, version, file };
    });
    writeFileSync(join(out, "set.json"), JSON.stringify(set, null, 2) + "\n");
    return set;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { version: { type: "string" } } });
  if (positionals.length !== 1) throw Error("usage: node tools/build/crates.mjs <directory> [--version <version>]");
  for (const { file } of pack(values.version ?? packages().get("lith").version, resolve(positionals[0]))) console.log(file);
}
