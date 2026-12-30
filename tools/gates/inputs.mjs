// What every suite reads, as one graph. An entry (a test file, a script, the body of a suite) leads to the modules it loads, the
// files, directories and programs it names, and to what is built before it: `lith`, `runtime`, a native module, a crate. A change
// concerns an entry when a changed file is in its closure (scope.mjs). Nothing here says that a file belongs to a suite: that is
// computed, or it stands as `reads` at the suite in catalogue.mjs.
//
// Nodes: a file is its path, and stands for its content alone. `run:<file>` is loaded by Node, started or read as a project, with
// all it leads to; `program:<file>` is compiled by lith, for which types count too. All names with a common
// start, such as a directory, are `below:<start>`; as a project, whose programs are compiled, `project:<start>`. `loads:<file>` is
// a module without the files it names, `code:<file>` one for whose imports that is true as well, `config:<file>` a tsconfig that
// another one extends. `manifest:<file>` is what a
// package.json says to who resolves an import. The others are `lith`, `lith:<command>`, `runtime`, `module:<name>`, `crate:<name>` and `npm:<name>`.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";
import { componentFiles } from "../build/component-inputs.mjs";
import { factsOf } from "./facts.mjs";
import { COMMANDS } from "./parts.mjs";
import { tracked } from "./tracked.mjs";

/** Whoever imports or starts one of these gets what it builds, and not all that its code names. */
const BUILDS = new Map([["tools/lib/native-lith.mjs", ["lith"]], ["tools/lith-native.mjs", ["lith"]],
  ["tools/build/liblith-cas.mjs", ["runtime"]], ["tools/build/archive-check.mjs", ["runtime"]], ["tools/build/checker-archive.mjs", ["runtime", "below:crates/lith-checker/", "below:tsrs/"]],
  ["tools/build/archive-seen.mjs", []]]); // notes what the others found, and names them

/** These name files of the repository to talk about them. What they import is read, what they name is not. */
// It loads the body of the one suite that it runs, which that suite's row leads to
const GATES = "tools/gates.mjs";
// Cargo.toml and the lock file are lists of what others are. The last three are static checks, which run for every change, and lend their functions
const NAMES = new Set(["Cargo.toml", "pnpm-lock.yaml", "tools/gates/catalogue.mjs", "tools/gates/scope.mjs", "tools/gates/inputs.mjs", "tools/gates/parts.mjs", "tools/ci/verdict.mjs", "tools/test/gates-scope.test.mjs", "tools/test/gates-base.test.mjs",
  "tools/gates/test-files.mjs", "tools/gates/surface.mjs", "tools/gates/unsafe-boundary.mjs", "tools/gates/stray-tests.mjs"]);

const SOURCES = "packages/compiler/src", TYPED_MACRO = "packages/host-node/src/typed-macro.mjs"; // it gives a macro the modules that lith gives one
/** Commands that are a word of their own; the others are common words, and count only where a program is told to do something. */
const DISTINCT = new Set(["bindgen", "init", "npm"]);
/** These pass a command on. Whatever else of lith imports a source of one makes that source, and what it imports, a part of every build. */
const CALLERS = new Set([...["cli.ts", "commands/run.ts"].map(name => `${SOURCES}/driver/${name}`), ...["cli-host.ts", "commands.ts", "inspector.ts"].map(name => "packages/host-native/src/" + name),
  ...["cli-host.mjs", "inspector.mjs", "commands/index.mjs", "commands/suite.mjs", "commands/toolchain.mjs", "commands/cache.mjs", "commands/control.mjs"].map(name => "packages/host-node/src/" + name)]);
/**
 * Paths of which the text says only the start, so high up that everything below it says nothing: what each stands for, by the module
 * that has it. One that is not here, and that no name in the same module completes, is an error of the check `inputs`.
 */
const MEANS = new Map([
  // which packages are published, their manifests say
  ["tools/build/npm-set.mjs", /^packages\/[^/]+\/package\.json$/],
  // a package on npm is what its `files` name, with the readme, whose examples npm-try.mjs builds
  ["tools/build/npm-pack.mjs", (file, inputs) => inputs.isPublished(file)], ["tools/ci/npm-try.mjs", (file, inputs) => inputs.isPublished(file)],
  // it packs packages of the workspace with everything they need; those that are private have no `files`
  ["packages/lapis-compiler/test/packed-contracts.test.mjs", (file, inputs) => inputs.isPublished(file) || /^(?:LICENSE$|packages\/(?:app\/|[^/]+\/package\.json$))/.test(file)],
  ["packages/lapis-capability-types/test/conditions.test.mjs", /^packages\/[^/]+\/src\/(?:host\/.*(?:web|unsupported|unimplemented)|playback-web)\.ts$/],
  ["packages/loro/test/compare.mjs", /^packages\/loro\/test\/(?:[^/]+\.ts|sync-web\.mjs)$/],
  // the plugin looks for the tsconfig above the file it transforms
  ["packages/web/test/serde.test.mjs", /^packages\/web\/tsconfig\.json$/],
  // cargo reads the manifests of the whole workspace
  ...["tools/build/crates.mjs", "tools/test/gates-crates.test.mjs"].map(file => [file, /(?:^|\/)Cargo\.toml$/]),
  // the programs of the platforms, found by a pattern
  ["packages/lapis-capability-types/test/programs.test.mjs", /^packages\/[^/]+\/test\/(?:android|linux|windows)\/[^/]+\.tsx?$/],
  // the scripts that generate the D-Bus bindings, what they read, and what they wrote
  ["packages/compiler/test/bindgen-dbus-packages.test.mjs", /^packages\/[^/]+\/(?:bindgen\/linux\/|src\/gen\/[^/]+\.dbus\.gen\.ts$|lith-native\.json$)/],
  // the same for the Android bindings
  ["packages/compiler/test/bindgen-android-packages.test.mjs", /^packages\/[^/]+\/(?:bindgen\/android\/|test-support\/gen\.sh$|(?:test-support\/)?(?:src\/gen\/[^/]+\.gen\.ts|lith-native\.json)$)/],
  // names in the same module say what they complete it with
  ["tools/gen.mjs", undefined], ["tools/test/gen-steps.test.mjs", undefined], ["tools/bench.mjs", undefined],
  ["packages/lapis-capability-types/test/support/browser.mjs", undefined], ["tests/lapis-probe/census.mjs", undefined], ["tools/test/test-results.test.mjs", undefined],
  // modules that the test writes, or that whoever starts it names
  ...["packages/compiler/test/host-output.test.mjs", "packages/lapis-compiler/test/spec.test.mjs", "packages/bindgen-android/test-support/host.mjs", "packages/app/test/windows.test.mjs",
    "packages/background/test/calls.mjs", "packages/bindgen-dbus/test/e2e.test.mjs", "packages/clipboard/test/linux.test.mjs"].map(file => [file, undefined]),
  // .git
  ["packages/host-node/src/cache-root.mjs", undefined],
  // it starts the script of a row, which the row leads to
  ["tools/gates.mjs", undefined], ["tools/gates/suites/shared.mjs", undefined],
  // static checks of the whole repository, which run for every change
  ["formal/stamp.mjs", /^(?:crates|packages\/compiler\/src)\/.*\.gen\.(?:rs|ts)$/],
  ["tools/gates/file-size.mjs", undefined], ["tools/gates/rt-entries.mjs", undefined], ["formal/consumers.mjs", undefined],
]);
/** These copy the files of MEANS and build none of them. */
const COPIES = new Set(["tools/build/npm-pack.mjs", "packages/lapis-compiler/test/packed-contracts.test.mjs"]);
/** A crate that is linked with a native module and declares none. */
const LINKED_WITH = new Map([["lith-presentation", "lapis"]]);

/** `jsxImportSource` of every program with JSX. */
const JSX = "@lapisui/core";
const SCRIPT = /\.[cm]?[jt]sx?$/, SOURCE = /\.tsx?$/;
/** The large directories at the root. "Everything below" one of them says nothing. */
const wide = start => ["", "packages", "crates", "tools", "tests", "formal"].includes(start.replace(/\/$/, ""));

const isConfig = file => /(?:^|\/)tsconfig[\w.-]*\.json$/.test(file);

/** Whether `file` is in a node `below:…` or `project:…`. A test is no part of what it lies in, nor are the tests of a package and its readme of its sources. */
export function within(node, file) {
  if (!/^(?:below|project):/.test(node)) return false;
  const start = node.slice(node.indexOf(":") + 1);
  return file.startsWith(start) && !file.endsWith(".test.mjs") && !/^packages\/[^/]+\/README\.md$/.test(file) && !(/^packages\/[^/]+\/$/.test(start) && /^(?:test|test-support|bench)\//.test(file.slice(start.length)));
}

export class Inputs {
  #facts = new Map(); #edges = new Map(); #manifests = new Map(); #cache; #cacheFile; #fresh = false; #sorted;
  /** Paths that lead to too much, by the module that has them: { file, path }. */
  vague = [];

  /** `gone`: files that a change removes. What would read them is found as if they were still there. */
  constructor(root, gone = []) {
    this.root = root;
    this.gone = new Set(gone);
    this.files = new Set([...tracked(root), ...gone]);
    this.#sorted = [...this.files].sort();
    this.#cacheFile = join(root, "out/gates-facts.json");
    // the facts follow from the text, the name and the two modules that make them
    const maker = this.#hash(readFileSync(join(import.meta.dirname, "facts.mjs")));
    try { this.#cache = JSON.parse(readFileSync(this.#cacheFile, "utf8")); } catch {}
    if (this.#cache?.maker !== maker) this.#cache = { maker, facts: {} };
    this.packages = new Map([...this.files].filter(file => /^packages\/[^/]+\/package\.json$/.test(file) && existsSync(join(root, file)))
      .map(file => [posix.dirname(file), JSON.parse(readFileSync(join(root, file), "utf8"))]).map(([dir, manifest]) => [manifest.name, { dir, manifest }]));
    this.#readCrates();
    const lists = componentFiles(root);
    this.component = Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, [...list, ...gone.filter(file => this.#wasIn(list, file))]]));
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
    let facts = { imports: [], paths: [], tokens: [], words: [], commands: [], told: [], exports: {} };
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
  /** Whether the nearest directory above a file that is gone has others of `list`, which is made by going through directories. */
  #wasIn(list, file) {
    for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) {
      if (this.below(dir + "/").some(other => !this.gone.has(other))) return list.some(other => other.startsWith(dir + "/"));
    }
    return false;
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
    // The members of the root manifest, and what they name by path. The others are workspaces of their own, whose packages Cargo does not know here
    const root = text("Cargo.toml"), dirs = field => [...new RegExp(`^${field}\\s*=\\s*\\[([^\\]]*)\\]`, "m").exec(root)?.[1].matchAll(/"([^"]+)"/g) ?? []].map(m => m[1]);
    const excluded = dirs("exclude"), isOut = name => excluded.some(dir => (this.crates.get(name).dir + "/").startsWith(dir + "/"));
    /** The names of the packages of the root workspace. */
    this.workspace = new Set(dirs("members").map(dir => byDir.get(dir)).filter(Boolean));
    for (const name of this.workspace) for (const dep of this.crates.get(name).deps) if (!isOut(dep)) this.workspace.add(dep);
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

  /** The crate of a directory, which leads to those it depends on. */
  #crateAt(dir) {
    const name = this.crateOf(dir + "/");
    return name && this.crates.get(name).dir === dir.replace(/\/$/, "") ? "crate:" + name : undefined;
  }

  // ---- Edges ----

  #config(file) {
    try { return JSON.parse(readFileSync(join(this.root, file), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/,(?=\s*[}\]])/g, "")); } catch { return {}; } // gone, or for a test of the error
  }
  /** What a tsconfig passes on to those that extend it: its options. The programs that it names are its own. */
  #configEdges(file) {
    const { extends: base } = this.#config(file), named = [base ?? []].flat().map(name => posix.join(posix.dirname(file), name));
    return [...named.filter(name => this.files.has(name)).map(name => "config:" + name)];
  }

  /** What a build finds beside the tsconfig of a program: its manifest, the files that the settings of lith there name, and the theme. */
  #projectEdges(dir) {
    const manifest = posix.join(dir, "package.json"), found = [posix.join(dir, "lith.theme.ts")];
    if (this.files.has(manifest)) {
      const take = value => typeof value === "string" ? found.push(posix.join(dir, value)) : Object.values(value ?? {}).forEach(take);
      take(this.#config(manifest).lith);
      found.push(manifest);
    }
    return found.filter(name => this.files.has(name)).map(name => SCRIPT.test(name) ? "program:" + name : name);
  }

  /** The nearest package.json above a file, below the root: Node reads there of what kind a module is. */
  #manifestOf(dir) {
    if (!this.#manifests.has(dir)) this.#manifests.set(dir, dir === "." ? undefined : this.files.has(dir + "/package.json") ? dir + "/package.json" : this.#manifestOf(posix.dirname(dir)));
    return this.#manifests.get(dir);
  }

  /** Where a symbolic link of the repository points. */
  #target(file) {
    const path = join(this.root, file);
    return this.files.has(file) && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? posix.join(posix.dirname(file), readlinkSync(path)) : undefined;
  }

  edges(node) {
    if (!this.#edges.has(node)) this.#edges.set(node, [...new Set(this.#find(node))].filter(to => to !== node));
    return this.#edges.get(node);
  }

  #find(node) {
    const at = node.indexOf(":"), kind = at < 0 ? "file" : node.slice(0, at), name = node.slice(at + 1);
    const target = this.#target(kind === "file" ? node : name);
    if (target !== undefined) return [kind === "file" ? target : name, ...kind === "file" ? [] : [`${kind}:${target}`]];
    switch (kind) {
      case "file": return node === "runtime" ? this.#runtime() : node === "lith" ? this.#lith() : node === "core" ? this.#core() : [];
      case "run": return [name, ...this.#fileEdges(name, false)];
      case "loads": return [name, ...this.#fileEdges(name, false, true)];
      case "config": return [name, ...this.#configEdges(name)];
      case "code": return [name, ...this.facts(name).imports.filter(([, onlyTypes]) => !onlyTypes).flatMap(([specifier]) => this.#import(name, specifier, false)).map(to => to.replace(/^run:/, "code:"))];
      case "program": return [name, ...this.#fileEdges(name, true)];
      case "below": return this.below(name).filter(file => within(node, file));
      case "project": return this.below(name).filter(file => within(node, file)).map(file => SOURCE.test(file) ? "program:" + file : file === name + "tsconfig.json" || file.endsWith(".sh") ? "run:" + file : file);
      case "lith": {
        if (name === "sources") return this.component.lith;
        const files = new Set(COMMANDS[name].flatMap(path => path.endsWith("/") ? this.below(path) : [path]));
        for (const file of files) if (SOURCE.test(file)) for (const to of this.#commandImports(file)) files.add(to);
        return [...files];
      }
      case "module": return [...this.modules.get(name) ?? []].map(crate => "crate:" + crate);
      case "crate": return this.#crate(name);
      default: return [];
    }
  }

  #inCommand = file => Object.values(COMMANDS).flat().some(path => path.endsWith("/") ? file.startsWith(path) : file === path);
  /** The sources of commands that a source of lith loads. */
  #commandImports = from => this.facts(from).imports.filter(([specifier, onlyTypes]) => !onlyTypes && specifier.startsWith(".")).map(([specifier]) => this.#module(posix.dirname(from), specifier)).filter(this.#inCommand);
  #shared;
  /** Whether a file belongs to a command that no build goes through. */
  commandSources(file) {
    if (!this.#inCommand(file)) return false;
    if (!this.#shared) {
      this.#shared = new Set(this.component.lith.filter(from => SOURCE.test(from) && !this.#inCommand(from) && !CALLERS.has(from)).flatMap(this.#commandImports));
      for (const from of this.#shared) for (const to of this.#commandImports(from)) this.#shared.add(to);
    }
    return !this.#shared.has(file);
  }

  /** The compiler sources that every build can read. */
  #core() { return this.component.lith.filter(file => file.startsWith("packages/compiler/") && !this.commandSources(file)); }
  /** A program that lith builds is the compiler, the standard library and the runtime. */
  #lith() {
    const configs = this.below("packages/std/").filter(isConfig).map(file => "config:" + file);
    return ["runtime", "below:packages/std/", ...configs, ...this.component.lith.filter(file => !this.commandSources(file))];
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
    // a cargo test, in tests/ or beside the source, can start a script of its crate
    const rust = own.filter(file => file.endsWith(".rs") && existsSync(join(this.root, file))).map(file => readFileSync(join(this.root, file), "utf8")).join("\n");
    const scripts = own.filter(file => file.endsWith(".mjs") && rust.includes(`"${posix.basename(file)}"`)).map(file => "run:" + file);
    return [...own, ...scripts, ...outside, ...deps.map(dep => "crate:" + dep), "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", ...this.below(".cargo/")];
  }
  get crateDirs() { return new Set([...this.crates.values()].map(({ dir }) => dir)); }

  /** Whether a file is in its package on npm, as `files` says, or is the readme. */
  isPublished(file) {
    const [, dir, path] = /^(packages\/[^/]+)\/(.+)$/.exec(file) ?? [], manifest = dir && this.packages.values().find(one => one.dir === dir)?.manifest;
    return manifest !== undefined && !manifest.private && ["README.md", "package.json", "lith-native.json", ...manifest.files ?? []].some(name => path === name || path.startsWith(name + "/"));
  }

  /** What the checks among NAMES read for themselves: each of them runs for every change. */
  readByCheck(file) { return NAMES.has(file) ? this.#fileEdges(file, false, false) : []; }

  #fileEdges(file, asProgram, only = NAMES.has(file)) {
    const mode = name => (SOURCE.test(name) ? "program:" : "run:") + name;
    if (file === GATES) return ["code:" + file];
    if (isConfig(file)) return [...this.#configEdges(file), ...this.#projectEdges(posix.dirname(file)), ...this.facts(file).tokens.flatMap(token => this.#token(posix.dirname(file), token))];
    if (BUILDS.has(file)) return ["code:" + file, ...BUILDS.get(file)];
    const { imports, paths, tokens, words } = this.facts(file), here = posix.dirname(file), own = this.#manifestOf(here), edges = own ? ["manifest:" + own] : [];
    for (const [specifier, onlyTypes] of imports) if (asProgram || !onlyTypes) edges.push(...this.#import(file, specifier, asProgram).filter(to => !CALLERS.has(file) || !this.commandSources(to.slice(to.indexOf(":") + 1))));
    if (CALLERS.has(file)) return [...edges, ...paths.some(({ path }) => path === SOURCES) ? ["core"] : []];
    // JSX imports its runtime without saying so
    if (asProgram && file.endsWith(".tsx")) edges.push(...this.#import(file, JSX, true));
    // what a build reads of a package that a program has a file of
    if (asProgram && own && this.files.has(posix.join(posix.dirname(own), "lith-native.json"))) edges.push(posix.join(posix.dirname(own), "lith-native.json"));
    // the macros of i18n read the catalogues of the program
    if (asProgram && imports.some(([specifier]) => /^@typelith\/i18n(?:\/|$)/.test(specifier))) {
      for (let dir = here; dir.includes("/"); dir = posix.dirname(dir)) edges.push(...this.below(dir + "/locales/").filter(name => name.endsWith(".po")));
    }
    if (only) return edges;
    // the name of a crate is one where Cargo is started, and a common word elsewhere
    const openStarts = [], beside = [], cargo = tokens.includes("cargo");
    for (const fact of paths) for (const { path, open } of this.#located(file, fact)) {
      if (path.startsWith("..") || path.startsWith("/")) continue;
      if (file === TYPED_MACRO && path.replace(/\/$/, "") === SOURCES) { edges.push("core"); continue; }
      if (!open && this.files.has(path)) {
        if (!fact.guess || path.includes("/")) edges.push(...this.#named(path));
        // the manifest of a program that a test has stands for the program
        if (posix.basename(path) === "package.json" && path.includes("/") && !this.packages.values().some(({ dir }) => dir === posix.dirname(path))) edges.push(`project:${posix.dirname(path)}/`);
      } else if (!open && this.#isDirectory(path || "/") && path !== "") {
        if (fact.use === "start" || (fact.guess && !path.includes("/"))) continue;
        if (cargo && this.#crateAt(path)) edges.push(this.#crateAt(path));
        else if (!wide(path)) edges.push(`${fact.use === "listed" ? "below" : "project"}:${path.replace(/\/$/, "")}/`);
        else if (fact.use !== "given") openStarts.push(path + "/");
      } else if (open && !fact.guess) {
        if (wide(path) && (path === "" || path.endsWith("/"))) openStarts.push(path);
        else if (!/^(?:out|target|node_modules)\//.test(path)) edges.push(this.#output(path) ?? (fact.use === "listed" ? "below:" : "project:") + path);
      } else if (!open && fact.use === "listed" && path === "" && !fact.guess) openStarts.push("");
      else if (!open && !fact.guess && path.includes("/")) {
        edges.push(this.#output(path) ?? path); // looked for, and not there
        // `mkdtempSync(join(root, "tests/x/run-"))`: what is made there can name its neighbours
        const above = posix.dirname(path);
        if (!wide(above) && this.#isDirectory(above)) beside.push(above + "/made");
      }
    }
    // the sources of a package name others in what they write, for a program that is not theirs
    const speaks = !/^packages\/[^/]+\/src\//.test(file);
    if (speaks) for (const token of tokens) edges.push(...this.#token(here, token, { openStarts, beside, cargo, starts: /\.(?:mjs|sh)$/.test(file) }));
    if (speaks && /\.(?:mjs|sh)$/.test(file)) for (const command of this.facts(file).commands) if (Object.hasOwn(COMMANDS, command)) edges.push("lith:" + command);
    for (const [specifier, command] of this.facts(file).told) if (Object.hasOwn(COMMANDS, command) && CALLERS.has(this.#module(here, specifier))) edges.push("lith:" + command);
    if (speaks) for (const word of words) edges.push(...this.#token(here, word).filter(node => !node.startsWith("run:")));
    if (MEANS.has(file)) return [...edges, ...MEANS.get(file) ? this.#sorted.filter(name => typeof MEANS.get(file) === "function" ? MEANS.get(file)(name, this) : MEANS.get(file).test(name)).map(name => COPIES.has(file) ? name : mode(name)) : []];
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
    // data that a package exports is there for a macro of another one, which reads it while it compiles whoever imports the package
    const data = field === "exports" ? Object.values(table).filter(value => typeof value === "string" && value.endsWith(".json")).map(value => posix.join(dir, value)).filter(file => this.files.has(file)) : [];
    // a build takes these beside the sources: the native modules, and the licenses of what the package has from others
    const native = [dir + "/lith-native.json", dir + "/lith-licenses.json"].filter(file => this.files.has(file));
    if (this.files.has(dir + "/lith-licenses.json")) native.push(`below:${dir}/licenses/`);
    const macro = manifest.lith ? Object.values(manifest.lith).flatMap(part => typeof part === "object" && part?.entry ? [posix.join(dir, part.entry)] : []) : [];
    return [`manifest:${dir}/package.json`, ...native, ...data, ...macro, ...(found.length ? found.map(path => this.files.has(path) ? mode(path) : `project:${dir}/src/`) : [`project:${dir}/src/`])];
  }

  /** A file that is named is started, compiled or read, by its kind; a workflow only read, for no test can start one. */
  #named = file => [file.startsWith(".github/") ? file : (SOURCE.test(file) ? "program:" : "run:") + file];

  #token(here, token, { openStarts = [], beside = [], cargo = false, starts = false } = {}) {
    if (token.startsWith("lith:native:")) return ["module:" + token.slice(12)];
    if (cargo && this.crates.has(token)) return ["crate:" + token];
    if (DISTINCT.has(token)) return starts ? ["lith:" + token] : [];
    if (token.startsWith("@")) {
      const name = token.split("/").slice(0, 2).join("/"), found = this.packages.get(name);
      return found ? this.#targets(found, "exports", "." + token.slice(name.length), file => (SOURCE.test(file) ? "program:" : "run:") + file) : [];
    }
    const path = token.replace(/\/$/, ""), own = /^packages\/[^/]+(?=\/)/.exec(here + "/")?.[0];
    // from the file, from its package, from the root; a workflow starts at the root
    const candidates = [posix.join(here, path), ...(path.includes("/") || here.startsWith(".github") ? [path.replace(/^(?:\.{0,2}\/)+/, ""), ...own ? [posix.join(own, path)] : []] : []), ...beside.filter(() => path.startsWith("../")).map(start => posix.join(start, path)), ...openStarts.map(start => posix.join(start || ".", path))];
    return [...new Set(candidates)].flatMap((name, i, all) => {
      if (this.files.has(name)) return this.#named(name);
      if (!(path.includes("/") || i >= all.length - openStarts.length) || wide(name) || name.startsWith("..") || !this.#isDirectory(name)) return [];
      return this.files.has(name + "/action.yml") ? ["run:" + name + "/action.yml"] : [cargo && this.#crateAt(name) || `project:${name}/`];
    });
  }
}

/** The nodes that `starts` lead to, each with the one before it. `stop` nodes are reached and not left. */
export function reached(inputs, starts, stop = () => false) {
  const from = new Map(starts.map(node => [node, undefined]));
  for (const node of from.keys()) if (!stop(node)) for (const next of inputs.edges(node)) if (!from.has(next)) from.set(next, node);
  return from;
}
