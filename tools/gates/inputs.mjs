// What every suite reads, as one graph. An entry (a test file, a script, the body of a suite) leads to the modules it loads, the
// files, directories and programs it names, and to what is built before it: `lith`, `runtime`, a native module, a crate. A change
// concerns an entry when a changed file is in its closure (scope.mjs). Nothing here says that a file belongs to a suite: that is
// computed, or it stands as `reads` at the suite in catalogue.mjs.
//
// Nodes: a file is its path, and stands for its content alone. `run:<file>` is loaded by Node, started or read as a project, with
// all it leads to; `program:<file>` is compiled by lith, for which types count too. All names with a common
// start, such as a directory, are `below:<start>`; as a project, whose programs are compiled, `project:<start>`. `loads:<file>` is
// a module without the files it names, `code:<file>` one for whose imports that is true as well. `manifest:<file>` is what a
// package.json says to who resolves an import. The others are `lith`, `lith:<command>`, `runtime`, `module:<name>`, `crate:<name>` and `npm:<name>`.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";
import { componentFiles } from "../build/component-inputs.mjs";
import { factsOf } from "./facts.mjs";
import { tracked } from "./tracked.mjs";

/** Whoever imports or starts one of these gets what it builds, and not all that its code names. */
const BUILDS = new Map([["tools/lib/native-lith.mjs", "lith"], ["tools/lith-native.mjs", "lith"],
  ["tools/build/liblith-cas.mjs", "runtime"], ["tools/build/archive-check.mjs", "runtime"], ["tools/build/checker-archive.mjs", "lith"],
  ["tools/build/archive-seen.mjs", undefined]]); // notes what the others found, and names them

/** These name files of the repository to talk about them. What they import is read, what they name is not. */
// The last three are static checks, which run for every change, and lend their functions
const NAMES = new Set(["tools/gates/catalogue.mjs", "tools/gates/scope.mjs", "tools/gates/inputs.mjs", "tools/ci/verdict.mjs", "tools/test/gates-scope.test.mjs",
  "tools/gates/surface.mjs", "tools/gates/unsafe-boundary.mjs", "tools/gates/stray-tests.mjs"]);

/**
 * The commands of lith that no build of a program goes through, and their sources. The command line imports them all, so no graph
 * can tell them apart. A test that has such a command among its strings reads them.
 */
const COMMANDS = {
  bindgen: ["packages/compiler/src/bindgen/"],
  init: ["packages/compiler/src/driver/commands/project.ts", "packages/compiler/src/driver/commands/templates.json"],
  npm: ["packages/compiler/src/host/commands/npm.ts"],
  toolchain: ["packages/compiler/src/host/commands/toolchain.ts", "packages/compiler/src/host/commands/registry.ts"],
};
/**
 * Paths of which the text says only the start, so high up that everything below it says nothing: what each stands for, by the module
 * that has it. One that is not here, and that no name in the same module completes, is an error of the check `inputs`.
 */
const MEANS = new Map([
  // the programs of the platforms, found by a pattern
  ["packages/lapis-capability-types/test/programs.test.mjs", /^packages\/[^/]+\/test\/(?:android|linux|windows)\/[^/]+\.tsx?$/],
  // it names all it expects to find
  ["packages/compiler/test/bindgen-dbus-packages.test.mjs", undefined], ["tools/gen.mjs", undefined], ["tools/test/gen-steps.test.mjs", undefined], ["tools/bench.mjs", undefined],
  ["packages/lapis-capability-types/test/support/browser.mjs", undefined], ["tests/lapis-probe/census.mjs", undefined], ["tools/test/test-results.test.mjs", undefined],
  // .git
  ["packages/host-node/src/cache-root.mjs", undefined],
  // it starts the script of a row, which the row leads to
  ["tools/gates.mjs", undefined], ["tools/gates/suites/shared.mjs", undefined],
  // static checks of the whole repository, which run for every change
  ["tools/gates/file-size.mjs", undefined], ["tools/gates/rt-entries.mjs", undefined], ["formal/consumers.mjs", undefined],
]);
/** A crate that is linked with a native module and declares none. */
const LINKED_WITH = new Map([["lith-presentation", "lapis"]]);

const SCRIPT = /\.[cm]?[jt]sx?$/, SOURCE = /\.tsx?$/;
/** The large directories at the root. "Everything below" one of them says nothing. */
const wide = start => ["", "packages", "crates", "tools", "tests", "formal"].includes(start.replace(/\/$/, ""));

/** Whether `file` is in a node `below:…` or `project:…`. A test is no part of what it lies in, nor are the tests of a package of its sources. */
export function within(node, file) {
  if (!/^(?:below|project):/.test(node)) return false;
  const start = node.slice(node.indexOf(":") + 1);
  return file.startsWith(start) && !file.endsWith(".test.mjs") && !(/^packages\/[^/]+\/$/.test(start) && /^(?:test|test-support|bench)\//.test(file.slice(start.length)));
}

export class Inputs {
  #facts = new Map(); #edges = new Map(); #cache; #cacheFile; #fresh = false; #sorted;
  /** Paths that lead to too much, by the module that has them: { file, path }. */
  vague = [];

  constructor(root, files = tracked(root)) {
    this.root = root;
    this.files = new Set(files);
    this.#sorted = [...this.files].sort();
    this.#cacheFile = join(root, "out/gates-facts.json");
    // the facts follow from the text, the name and the two modules that make them
    const maker = this.#hash(readFileSync(join(import.meta.dirname, "facts.mjs")));
    try { this.#cache = JSON.parse(readFileSync(this.#cacheFile, "utf8")); } catch {}
    if (this.#cache?.maker !== maker) this.#cache = { maker, facts: {} };
    this.packages = new Map([...this.files].filter(file => /^packages\/[^/]+\/package\.json$/.test(file) && existsSync(join(root, file)))
      .map(file => [posix.dirname(file), JSON.parse(readFileSync(join(root, file), "utf8"))]).map(([dir, manifest]) => [manifest.name, { dir, manifest }]));
    this.#readCrates();
    this.component = componentFiles(root);
  }

  #hash = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 32);

  /** Keeps what was read for the next process of this checkout. */
  save() {
    if (!this.#fresh) return;
    mkdirSync(dirname(this.#cacheFile), { recursive: true });
    writeFileAtomicSync(this.#cacheFile, JSON.stringify(this.#cache));
    this.#fresh = false;
  }

  facts(file) {
    if (this.#facts.has(file)) return this.#facts.get(file);
    let facts = { imports: [], paths: [], tokens: [], words: [], exports: {} };
    if (this.files.has(file) && lstatSync(join(this.root, file), { throwIfNoEntry: false })?.isFile()) {
      const bytes = readFileSync(join(this.root, file)), key = this.#hash(file + "\0" + this.#hash(bytes));
      if (!this.#cache.facts[key]) {
        this.#cache.facts[key] = factsOf(file, bytes.toString("utf8"));
        this.#fresh = true;
      }
      facts = this.#cache.facts[key];
    }
    this.#facts.set(file, facts);
    return facts;
  }

  below(start) {
    let low = 0, high = this.#sorted.length;
    while (low < high) { const middle = (low + high) >> 1; if (this.#sorted[middle] < start) low = middle + 1; else high = middle; }
    const found = [];
    while (this.#sorted[low]?.startsWith(start)) found.push(this.#sorted[low++]);
    return found;
  }
  #isDirectory = path => this.below(path.endsWith("/") ? path : path + "/").length > 0;

  // ---- Crates: a manifest names others by path, a source says which module its crate is ----

  #readCrates() {
    const text = file => existsSync(join(this.root, file)) ? readFileSync(join(this.root, file), "utf8") : "";
    this.crates = new Map();
    for (const file of this.files) {
      if (!/^crates\/.*Cargo\.toml$/.test(file)) continue;
      const manifest = text(file), dir = posix.dirname(file), name = /^\[package\][^[]*?^name\s*=\s*"([^"]+)"/ms.exec(manifest)?.[1];
      if (name) this.crates.set(name, { dir, deps: [...manifest.matchAll(/path\s*=\s*"([^"]+)"/g)].map(m => posix.join(dir, m[1])), modules: [] });
    }
    const byDir = new Map([...this.crates].map(([name, { dir }]) => [dir, name]));
    for (const crate of this.crates.values()) crate.deps = crate.deps.map(dir => byDir.get(dir)).filter(Boolean);
    for (const file of this.files) {
      if (!/^crates\/.*\/src\/.*\.rs$/.test(file)) continue;
      const module = /\bnative_module!\s*\(\s*name\s*=\s*"(\w+)"/.exec(text(file))?.[1], owner = module && this.crateOf(file);
      if (owner) this.crates.get(owner).modules.push(module);
    }
    const closure = names => { const all = new Set(names); for (const name of all) for (const dep of this.crates.get(name)?.deps ?? []) all.add(dep); return all; };
    this.closure = closure;
    // what a native package of a user is built with is in every program
    const everywhere = closure(["lith"]);
    /** native module → the crates that only it, and others like it, are made of */
    this.modules = new Map();
    for (const [name, { modules }] of this.crates) {
      const all = LINKED_WITH.has(name) ? [LINKED_WITH.get(name)] : modules;
      for (const module of all) this.modules.set(module, new Set([...this.modules.get(module) ?? [], ...[...closure([name])].filter(crate => !everywhere.has(crate))]));
    }
  }

  /** The crate whose directory is nearest above `file`. */
  crateOf(file) {
    return [...this.crates].filter(([, { dir }]) => file.startsWith(dir + "/")).sort((a, b) => b[1].dir.length - a[1].dir.length)[0]?.[0];
  }

  // ---- Edges ----

  edges(node) {
    if (!this.#edges.has(node)) this.#edges.set(node, [...new Set(this.#find(node))].filter(to => to !== node));
    return this.#edges.get(node);
  }

  #find(node) {
    const at = node.indexOf(":"), kind = at < 0 ? "file" : node.slice(0, at), name = node.slice(at + 1);
    switch (kind) {
      case "file": return node === "runtime" ? this.#runtime() : node === "lith" ? this.#lith() : [];
      case "run": return [name, ...this.#fileEdges(name, false)];
      case "loads": return [name, ...this.#fileEdges(name, false, true)];
      case "code": return [name, ...this.facts(name).imports.filter(([, onlyTypes]) => !onlyTypes).flatMap(([specifier]) => this.#import(name, specifier, false)).map(to => to.replace(/^run:/, "code:"))];
      case "program": return [name, ...this.#fileEdges(name, true)];
      case "below": return this.below(name).filter(file => within(node, file));
      case "project": return this.below(name).filter(file => within(node, file)).map(file => SOURCE.test(file) ? "program:" + file : file === name + "tsconfig.json" ? "run:" + file : file);
      case "lith": return [...COMMANDS[name].flatMap(path => path.endsWith("/") ? this.below(path) : [path])];
      case "module": return [...this.modules.get(name) ?? []].map(crate => "crate:" + crate);
      case "crate": return this.#crate(name);
      default: return [];
    }
  }

  /** A program that lith builds is the compiler, the standard library and the runtime. */
  #lith() {
    const apart = Object.values(COMMANDS).flat();
    return ["runtime", "below:packages/std/", ...this.component.lith.filter(file => !apart.some(path => path.endsWith("/") ? file.startsWith(path) : file === path))];
  }

  #runtime() {
    const optional = new Set([...this.modules.values()].flatMap(set => [...set]));
    return this.component.runtime.filter(file => !file.startsWith("crates/") || !optional.has(this.crateOf(file)));
  }

  #crate(name) {
    const { dir, deps } = this.crates.get(name), own = this.below(dir + "/").filter(file => this.crateOf(file) === name);
    // `include_str!("../../x")`, `build = "../x.rs"`, and paths after CARGO_MANIFEST_DIR
    const outside = own.filter(file => /\.(?:rs|toml)$/.test(file) && existsSync(join(this.root, file)))
      .flatMap(file => [...readFileSync(join(this.root, file), "utf8").matchAll(/"((?:\.?\/)?(?:\.\.\/)+[^"\s]+)"/g)].flatMap(([, path]) => [posix.join(posix.dirname(file), path), posix.join(dir, "./" + path)]))
      .flatMap(path => this.files.has(path) ? [path] : !wide(path) && !path.startsWith("..") && this.#isDirectory(path) && !this.crateDirs.has(path) ? [`below:${path}/`] : []);
    return [...own, ...outside, ...deps.map(dep => "crate:" + dep), "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", ...this.below(".cargo/")];
  }
  get crateDirs() { return new Set([...this.crates.values()].map(({ dir }) => dir)); }

  #fileEdges(file, asProgram, only = NAMES.has(file)) {
    const mode = name => (SOURCE.test(name) ? "program:" : "run:") + name;
    if (BUILDS.has(file)) return ["code:" + file, ...[BUILDS.get(file)].filter(Boolean)];
    const { imports, paths, tokens, words } = this.facts(file), here = posix.dirname(file), own = /^packages\/[^/]+\//.exec(file)?.[0] + "package.json", edges = this.files.has(own) ? ["manifest:" + own] : [];
    for (const [specifier, onlyTypes] of imports) if (asProgram || !onlyTypes) edges.push(...this.#import(file, specifier, asProgram));
    if (only) return edges;
    const openStarts = [];
    for (const fact of paths) for (const { path, open } of this.#located(file, fact)) {
      if (path.startsWith("..") || path.startsWith("/")) continue;
      if (!open && this.files.has(path)) {
        if (!fact.guess || path.includes("/")) edges.push(...this.#named(path));
      } else if (!open && this.#isDirectory(path || "/") && path !== "") {
        if (fact.use === "start" || (fact.guess && !path.includes("/"))) continue;
        if (!wide(path)) edges.push(`${fact.use === "listed" ? "below" : "project"}:${path.replace(/\/$/, "")}/`);
        else if (fact.use !== "given") openStarts.push(path + "/");
      } else if (open && !fact.guess) {
        if (wide(path) && (path === "" || path.endsWith("/"))) openStarts.push(path);
        else if (!/^(?:out|target|node_modules)\//.test(path)) edges.push(this.#output(path) ?? (fact.use === "listed" ? "below:" : "project:") + path);
      } else if (!open && fact.use === "listed" && path === "" && !fact.guess) openStarts.push("");
      else if (!open && !fact.guess && path.includes("/")) edges.push(this.#output(path) ?? path); // looked for, and not there
    }
    // the sources of a package name others in what they write, for a program that is not theirs
    const speaks = !/^packages\/[^/]+\/src\//.test(file);
    // the name of a crate is one where Cargo is started, and a common word elsewhere
    const cargo = tokens.includes("cargo");
    if (speaks) for (const token of tokens) edges.push(...this.#token(here, token, { openStarts, cargo, starts: /(?:^|\/)tests?\/.*\.mjs$/.test(file) }));
    if (speaks) for (const word of words) edges.push(...this.#token(here, word).filter(node => !node.startsWith("run:")));
    if (MEANS.has(file)) return [...edges, ...MEANS.get(file) ? this.#sorted.filter(name => MEANS.get(file).test(name)).map(name => mode(name)) : []];
    // names in the same module may say what an open path is completed with
    for (const start of new Set(openStarts)) {
      if (![...tokens, ...words].some(token => this.files.has(start + token) || (start && this.#isDirectory(start + token)))) this.vague.push({ file, path: start });
    }
    return edges;
  }

  /** The paths of a fact; one that starts at a constant of another module is followed there. */
  #located(file, { path, open, from }, depth = 0) {
    if (!from) return [{ path, open }];
    const target = depth < 5 && from[0].startsWith(".") && this.#module(posix.dirname(file), from[0]);
    return ((target && this.facts(target).exports[from[1]]) || []).flatMap(start => this.#located(target, start, depth + 1))
      .map(start => start.open ? start : { path: posix.join(start.path || ".", path || ".").replace(/^\.$/, ""), open });
  }

  #module(here, specifier) {
    const path = posix.join(here, specifier.replace(/[?#].*$/, ""));
    return [path, path.replace(/\.js$/, ".ts"), path.replace(/\.jsx?$/, ".tsx"), path.replace(/\.mjs$/, ".mts")].find(name => this.files.has(name)) ?? path;
  }

  /** dist/ of a package is made of its sources. */
  #output(path) {
    const dir = /^packages\/[^/]+(?=\/(?:dist|lib)\/)/.exec(path)?.[0];
    return dir && !this.files.has(path) && !this.below(path).length ? `project:${dir}/src/` : undefined;
  }

  #import(file, specifier, asProgram) {
    const here = posix.dirname(file), mode = target => (asProgram && SOURCE.test(target) ? "program:" : "run:") + target;
    if (specifier.startsWith(".")) return [this.#output(posix.join(here, specifier)) ?? mode(this.#module(here, specifier))];
    // Node has no native modules: a test puts something in their place
    if (specifier.startsWith("lith:native:")) return asProgram ? ["module:" + specifier.slice(12)] : [];
    // in Node a stand-in of the platform module (ts-loader.mjs); a program gets that of the standard library, which is in `lith`
    const standIn = !asProgram && specifier.startsWith("lith:") && `packages/host-node/src/lith/${specifier.slice(5)}.mjs`;
    if (/^(?:node|lith):/.test(specifier)) return this.files.has(standIn) ? ["run:" + standIn] : [];
    if (specifier.startsWith("#")) {
      const own = [...this.packages.values()].find(({ dir }) => file.startsWith(dir + "/"));
      return own ? this.#targets(own, "imports", specifier, mode) : [];
    }
    const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/"), found = this.packages.get(name);
    return found ? this.#targets(found, "exports", "." + specifier.slice(name.length), mode) : ["npm:" + name];
  }

  /** What `exports` or `imports` of a package leads to, under every condition. */
  #targets({ dir, manifest }, field, key, mode) {
    const table = typeof manifest[field] === "string" ? { ".": manifest[field] } : manifest[field] ?? {}, found = [];
    const take = (value, star) => {
      if (typeof value === "string") found.push(posix.join(dir, value.replaceAll("*", star)));
      else for (const inner of Object.values(value ?? {})) take(inner, star);
    };
    for (const [pattern, value] of Object.entries(table)) {
      const [before, after] = pattern.split("*");
      if (pattern === key) take(value, "");
      else if (after !== undefined && key.startsWith(before) && key.endsWith(after)) take(value, key.slice(before.length, key.length - after.length));
    }
    const native = this.files.has(dir + "/lith-native.json") ? [dir + "/lith-native.json"] : [];
    const macro = manifest.lith ? Object.values(manifest.lith).flatMap(part => typeof part === "object" && part?.entry ? [posix.join(dir, part.entry)] : []) : [];
    return [`manifest:${dir}/package.json`, ...native, ...macro, ...(found.length ? found.map(path => this.files.has(path) ? mode(path) : `project:${dir}/src/`) : [`project:${dir}/src/`])];
  }

  /** A file that is named is started, compiled or read, by its kind. */
  #named = file => [(SOURCE.test(file) ? "program:" : "run:") + file];

  #token(here, token, { openStarts = [], cargo = false, starts = false } = {}) {
    if (token.startsWith("lith:native:")) return ["module:" + token.slice(12)];
    if (cargo && this.crates.has(token)) return ["crate:" + token];
    if (Object.hasOwn(COMMANDS, token)) return starts ? ["lith:" + token] : [];
    if (token.startsWith("@")) {
      const name = token.split("/").slice(0, 2).join("/"), found = this.packages.get(name);
      return found ? this.#targets(found, "exports", "." + token.slice(name.length), file => (SOURCE.test(file) ? "program:" : "run:") + file) : [];
    }
    const path = token.replace(/\/$/, ""), own = /^packages\/[^/]+(?=\/)/.exec(here + "/")?.[0];
    // from the file, from its package, from the root; a workflow starts at the root
    const candidates = [posix.join(here, path), ...(path.includes("/") || here.startsWith(".github") ? [path.replace(/^(?:\.{0,2}\/)+/, ""), ...own ? [posix.join(own, path)] : []] : []), ...openStarts.map(start => posix.join(start || ".", path))];
    return [...new Set(candidates)].flatMap((name, i, all) => {
      if (this.files.has(name)) return this.#named(name);
      if (!(path.includes("/") || i >= all.length - openStarts.length) || wide(name) || name.startsWith("..") || !this.#isDirectory(name)) return [];
      return this.files.has(name + "/action.yml") ? ["run:" + name + "/action.yml"] : [`project:${name}/`];
    });
  }
}

/** The nodes that `starts` lead to, each with the one before it. `stop` nodes are reached and not left. */
export function reached(inputs, starts, stop = () => false) {
  const from = new Map(starts.map(node => [node, undefined]));
  for (const node of from.keys()) if (!stop(node)) for (const next of inputs.edges(node)) if (!from.has(next)) from.set(next, node);
  return from;
}
