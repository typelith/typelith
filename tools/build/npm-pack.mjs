// Packs the npm packages of this repository as they are published, one tarball for each, and compares them with what npm has.
//
//   node tools/build/npm-pack.mjs <directory> --version <version> --lith <version> [--interface <hash>]
//
// --version  that of every package. They need each other in exactly this version, since they are tested as one set.
// --lith     the oldest toolchain that can compile them (`engines.lith`)
//
// The same sources give the same bytes. A tarball has what `files` of the package names, a README, the licence, and a package.json that
// says nothing of this checkout. Uploading is the work of tools/ci/publish.mjs.
import { stripTypeScriptTypes } from "node:module";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { importSpecifiers } from "../lib/typescript.mjs";
import { npmSet } from "./npm-set.mjs";
import { outputsBuilt } from "./package-outputs.mjs";
import { machineNames, machineTraces } from "./portable.mjs";
import { tar } from "./tar.mjs";

/** A package is text that people wrote, and what tsc made of it: no build puts the name of a machine there, and a machine may be called like any word. */
const WRITTEN = { host: "" };

const REPOSITORY = "https://github.com/typelith/typelith";
// A package that is published has none of these: tests, their fixtures, what generates its sources
const UNWANTED = /(^|\/)(test|tests|test-support|fixtures|bench|bindgen|node_modules)\/|\.test\.|(^|\/)tsconfig[^/]*\.json$|\.tsbuildinfo$|(^|\/)\./;

/** package.json as it is published. */
function published({ dir, manifest }, set, { version, lith, contract }) {
  const { name, description, license, private: _private, scripts: _scripts, devDependencies: _dev, version: _version, files: _files, engines, ...rest } = manifest;
  if (!description) throw Error(`${name} has no description`);
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    if (!rest[field]) continue;
    rest[field] = Object.fromEntries(Object.entries(rest[field]).map(([needed, range]) => {
      if (!range.startsWith("workspace:")) return [needed, range];
      if (!set.has(needed)) throw Error(`${name} needs ${needed}, which is not published`);
      return [needed, version];
    }));
  }
  return { name, version, description, license, repository: { type: "git", url: `git+${REPOSITORY}.git`, directory: "packages/" + posix.basename(dir.replaceAll("\\", "/")) },
    homepage: REPOSITORY + "#readme", bugs: REPOSITORY + "/issues", engines: { ...engines, lith: ">=" + lith }, ...(contract ? { lithInterface: contract } : {}), ...rest };
}

/** Paths of the files below `path`, in no order. */
function below(dir, path) {
  const full = join(dir, path);
  if (!existsSync(full)) throw Error(`${full} is missing; is it built? (node tools/build/package-outputs.mjs)`);
  return statSync(full).isDirectory() ? readdirSync(full).flatMap(name => below(dir, path + "/" + name)) : [path];
}

/** What a relative import of `path` loads, out of `files`; `target`: the path it would have. A declaration keeps the name of its source. */
function loads(files, path, text) {
  const target = posix.join(posix.dirname(path), text), stem = target.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, "");
  return { target, file: [target, ...[".ts", ".tsx", ".d.ts", ".mts", ".d.mts"].map(end => stem + end), target + ".ts"].find(file => files.has(file)) };
}
const CODE = /\.[cm]?[jt]sx?$/;
const relativeImports = (path, data) => importSpecifiers(path, data.toString("utf8")).map(({ text }) => text).filter(text => text.startsWith("."));

/**
 * Takes out the sources that need a file outside of their package, themselves or through another: in the checkout they work, and what is
 * published of them is their built form. The conditions of `exports` that name them go too.
 */
function withoutCheckoutSources(name, manifest, files) {
  const importers = new Map(), out = [];
  for (const [path, data] of files) {
    if (!CODE.test(path)) continue;
    for (const text of relativeImports(path, data)) {
      const { target, file } = loads(files, path, text);
      if (target.startsWith("../")) out.push(path);
      else if (file) importers.set(file, [...importers.get(file) ?? [], path]);
    }
  }
  const gone = new Set();
  for (let path; (path = out.pop());) if (!gone.has(path)) { gone.add(path); files.delete(path); out.push(...importers.get(path) ?? []); }
  const prune = value => {
    if (value === null) return value; // "not for this condition"
    if (typeof value === "string") return gone.has(value.slice(2)) ? undefined : value;
    const kept = Object.entries(value).map(([key, inner]) => [key, prune(inner)]).filter(([, inner]) => inner !== undefined);
    return kept.length ? Object.fromEntries(kept) : undefined;
  };
  for (const field of ["exports", "imports"]) for (const [key, value] of Object.entries(manifest[field] ?? {})) {
    const kept = prune(value);
    if (kept === undefined || (kept !== null && typeof kept === "object" && !("default" in kept) && "default" in value)) throw Error(`${name}: ${key} works only inside the checkout`);
    manifest[field] = { ...manifest[field], [key]: kept };
  }
}

/** The source `code` with each import as `change` gives it. */
function withImports(path, code, change) {
  for (const { text, end } of importSpecifiers(path, code).reverse()) code = code.slice(0, end - 1 - text.length) + change(text) + code.slice(end - 1);
  return code;
}

/** An import may end in .ts only where the project allows it, and the project of a user is not ours: .js names the same module everywhere. */
function plainImports(files) {
  for (const [path, data] of files) if (TYPED.test(path)) files.set(path, Buffer.from(withImports(path, data.toString("utf8"), text => TYPED.test(text) && text.startsWith(".") ? text.replace(/\.tsx?$/, ".js") : text)));
}
const TYPED = /(?<!\.d)\.tsx?$/;

/**
 * What a package runs in Node is JavaScript: Node takes the types out of TypeScript, but not below node_modules. Each TypeScript module
 * that JavaScript of the package loads gets a twin of that name in JavaScript, and an entry of `exports` that is one has it as `default`.
 */
function addNodeTwins(manifest, files) {
  const twins = new Map(), todo = [...files.keys()].filter(path => /\.m?js$/.test(path) && !path.startsWith("dist/"));
  for (let path; (path = todo.pop());) {
    const typed = twins.get(path);
    const code = typed ? stripTypeScriptTypes(files.get(typed).toString("utf8")) : files.get(path).toString("utf8");
    files.set(path, Buffer.from(withImports(path, code, text => {
      const file = text.startsWith(".") && loads(files, path, text).file;
      if (!file || !file.endsWith(".ts") || file.endsWith(".d.ts")) return text;
      const twin = file.replace(/\.ts$/, ".js");
      if (files.has(twin) && !twins.has(twin)) throw Error(`${manifest.name}: ${twin} is there already`);
      if (!twins.has(twin)) { twins.set(twin, file); todo.push(twin); }
      return text.replace(/\.ts$/, ".js");
    })));
  }
  const byType = new Map([...twins].map(([twin, file]) => ["./" + file, "./" + twin]));
  for (const [key, value] of Object.entries(manifest.exports ?? {})) if (byType.has(value)) manifest.exports = { ...manifest.exports, [key]: { lith: value, typelith: value, types: value, default: byType.get(value) } };
}

const targets = value => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(targets) : [];

/** Macros import the interface of the compiler, which the toolchain gives them. */
const PROVIDED = "@typelith/compiler";
const packageOf = text => /^(?:\.|#|\/|[a-z]+:)/.test(text) ? undefined : text.split("/").slice(0, text.startsWith("@") ? 2 : 1).join("/");
/** What is wrong with the files of a package: a map path -> bytes. */
export function packageProblems(manifest, files, names = machineNames([], WRITTEN)) {
  const problems = [], declared = new Set([PROVIDED, ...["dependencies", "peerDependencies", "optionalDependencies"].flatMap(field => Object.keys(manifest[field] ?? {}))]);
  const native = files.get("lith-native.json"), swift = new Set();
  if (native) for (const [path, { requires }] of Object.entries(JSON.parse(native).modules)) {
    if (!files.has(path)) problems.push(`lith-native.json names ${path}, which is not there`);
    for (const source of requires.swiftSources ?? []) swift.add(source);
    for (const spec of requires.swiftModules ?? []) swift.add(spec.slice(spec.indexOf("=") + 1));
  }
  for (const path of swift) if (!files.has(path)) problems.push(`lith-native.json names ${path}, which is not there`);
  for (const path of files.keys()) {
    // A Swift module compiled with the program may live beside its generator.
    if (swift.has(path) && /^bindgen\/darwin\/[^/.]+\.swift$/.test(path)) continue;
    if (UNWANTED.test(path)) problems.push(`${path} is not for users`);
  }
  for (const wanted of ["package.json", "README.md", "LICENSE"]) if (!files.has(wanted)) problems.push(`no ${wanted}`);
  // A pattern such as ./src/* stands for files that nothing here can name
  for (const target of targets([manifest.exports, manifest.imports, manifest.bin, manifest.lith?.macro?.entry, manifest.lith?.commands]))
    if (target.startsWith("./") && !target.includes("*") && !files.has(target.slice(2))) problems.push(`package.json names ${target}, which is not there`);
  // The first condition that holds is taken, and Typelith reads `types` too: before its own it would find declarations and no source
  for (const [key, value] of Object.entries(manifest.exports ?? {})) {
    const conditions = Object.keys(value), own = conditions.findIndex(name => name === "lith" || name === "typelith");
    if (typeof value === "object" && own > conditions.indexOf("types") && conditions.includes("types")) problems.push(`${key} of \`exports\` has \`types\` before \`${conditions[own]}\``);
  }
  for (const [path, data] of files) {
    const traces = machineTraces(data, names);
    if (traces.length) problems.push(`${path} names this machine: ${traces.slice(0, 5).join("  ")}`);
    if (CODE.test(path)) for (const name of new Set(importSpecifiers(path, data.toString("utf8")).map(({ text }) => packageOf(text)))) if (name && name !== manifest.name && !declared.has(name)) problems.push(`${path} imports ${name}, which package.json does not name`);
    if (CODE.test(path)) for (const text of new Set(relativeImports(path, data))) if (!loads(files, path, text).file) problems.push(`${path} imports ${text}, which is not there`);
  }
  return problems;
}

/** [{ name, version, manifest, files }] of the whole set; throws when a package is not fit to be published. */
export function packAll(root, options) {
  if (!outputsBuilt(root)) throw Error("the packages are not built from these sources: node tools/build/package-outputs.mjs");
  const set = npmSet(root), names = new Set(set.map(p => p.name)), machine = machineNames([root], WRITTEN), problems = [];
  const packed = set.map(one => {
    if (!one.manifest.files) throw Error(`${one.name} does not say its \`files\``);
    const manifest = published(one, names, options), files = new Map();
    // As npm reads it: "!path" leaves a file out
    const left = new Set(one.manifest.files.filter(entry => entry.startsWith("!")).map(entry => entry.slice(1)));
    for (const path of one.manifest.files.filter(entry => !entry.startsWith("!")).flatMap(entry => below(one.dir, entry))) if (!left.has(path)) files.set(path, readFileSync(join(one.dir, path)));
    withoutCheckoutSources(one.name, manifest, files);
    addNodeTwins(manifest, files);
    plainImports(files);
    files.set("package.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n"));
    if (existsSync(join(one.dir, "README.md"))) files.set("README.md", readFileSync(join(one.dir, "README.md")));
    // LICENSING.md: a package can have another license than the repository
    files.set("LICENSE", readFileSync(join(root, manifest.license === "MPL-2.0" ? "LICENSE" : `LICENSES/${manifest.license}.txt`)));
    if (manifest.license !== "MIT" && [...files.values()].some(data => data.toString("utf8").startsWith("// SPDX-License-Identifier: MIT\n")))
      files.set("LICENSE-MIT", readFileSync(join(root, "LICENSES/MIT.txt")));
    if (existsSync(join(one.dir, "lith-native.json"))) files.set("lith-native.json", readFileSync(join(one.dir, "lith-native.json")));
    problems.push(...packageProblems(manifest, files, machine).map(problem => `${one.name}: ${problem}`));
    return { name: one.name, version: options.version, manifest, files };
  });
  if (problems.length) throw Error("not fit to be published:\n  " + problems.join("\n  "));
  return packed;
}

export const tarball = files => gzipSync(tar([...files].map(([name, data]) => ({ name: "package/" + name, data }))), { level: 9 });

/** The files of a tarball: path in the package -> bytes. */
export function unpack(bytes) {
  const data = gunzipSync(bytes, { maxOutputLength: 256 << 20 }), files = new Map(), text = (at, length) => data.toString("utf8", at, at + length).split("\0")[0];
  for (let at = 0; at + 512 <= data.length && data[at];) {
    const size = parseInt(text(at + 124, 12), 8), name = [text(at + 345, 155), text(at, 100)].filter(Boolean).join("/");
    if (data[at + 156] === 48 || data[at + 156] === 0) files.set(name.split("/").slice(1).join("/"), data.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Writes the tarballs and set.json, [{ name, version, file }] in the order in which they can be installed. */
export function packInto(root, directory, options) {
  const packed = packAll(root, options);
  mkdirSync(directory, { recursive: true });
  const set = packed.map(({ name, version, files }) => {
    const file = `${name.replace("@", "").replace("/", "-")}-${version}.tgz`, bytes = tarball(files);
    writeFileSync(join(directory, file), bytes);
    console.log(`${(bytes.length / 1024).toFixed(0).padStart(6)} KB ${String(files.size).padStart(4)} files  ${name}`);
    return { name, version, file };
  });
  writeFileSync(join(directory, "set.json"), JSON.stringify(set, null, 2) + "\n");
  return set;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { version: { type: "string" }, lith: { type: "string" }, interface: { type: "string" } } });
  if (positionals.length !== 1 || !values.version || !values.lith) throw Error("usage: node tools/build/npm-pack.mjs <directory> --version <version> --lith <version> [--interface <hash>]");
  const root = resolve(import.meta.dirname, "../.."), out = resolve(positionals[0]);
  if (existsSync(out)) throw Error(out + " exists");
  packInto(root, out, { version: values.version, lith: values.lith, contract: values.interface });
}
