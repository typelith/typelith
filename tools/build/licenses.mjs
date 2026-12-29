// The licences of the third-party code in the shards: which packages each archive member has code of, and
// their texts. tools/build/liblith-cas.mjs writes the result into the prefix as licenses.json; `lith build` picks from it by what it links.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseLicenses } from "../../packages/compiler/src/util/licenses.ts";

const UPSTREAM = new URL("../../crates/lith-prebuild/licenses/", import.meta.url);
const FILE = /^(?:un)?(?:licen[cs]e|copying|copyright|notice|patents)/i;
const SKIP = /^(?:tests?|testdata|benches|benchmarks|examples?|fuzz|doc|docs|target|node_modules|\..*)$/i;
export const STD = "std";
/** Where our own source is. MPL-2.0 §3.2(a) asks that whoever gets a binary is told. */
const SOURCE = "https://github.com/typelith/typelith";
const OWN_NOTICE = `This program contains parts of Typelith and Lapis, in compiled form. Their source code is available under the
Mozilla Public License, v. 2.0, at ${SOURCE}. The license is at https://mozilla.org/MPL/2.0/.`;

/** The files that decide licenses.json besides Cargo's output. */
export const licenseInputs = () => [new URL(import.meta.url), ...readdirSync(UPSTREAM).sort().map(f => new URL(f, UPSTREAM))];

/** The license files of a package, those of C code it brings along included (`zstd/LICENSE`). */
export function licenseTexts(dir, depth = 3) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    if (e.isDirectory()) {
      if (depth > 0 && !SKIP.test(e.name)) out.push(...licenseTexts(join(dir, e.name), depth - 1));
      // A program or a table may be called license.rs
    } else if (FILE.test(e.name) && !/\.(?:rs|c|h|cc|cpp|js|ts|py|json|toml|html|spdx|hbs)$/i.test(e.name)) out.push(readFileSync(join(dir, e.name), "utf8"));
  }
  return [...new Set(out.map(clean))].filter(t => t !== "");
}
const clean = text => text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "");

const repo = url => /([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url ?? "")?.[1]?.toLowerCase();

/** The texts of a crate: its own, else those kept of its repository, else Apache-2.0 if it may be had under that: its text is always
 * the same, while the others name their holder. */
function crateTexts(pkg, standard) {
  const own = licenseTexts(dirname(pkg.manifest_path));
  if (own.length > 0) return own;
  if (/(?:^|OR |\/)Apache-2\.0(?! WITH)/.test(pkg.license ?? "") && !/ AND /.test(pkg.license)) return [standard("Apache-2.0")].filter(Boolean);
  const kept = JSON.parse(readFileSync(new URL("sources.json", UPSTREAM), "utf8")).find(s => s.repository.toLowerCase() === repo(pkg.repository));
  if (kept === undefined) return [];
  return [clean(readFileSync(new URL(kept.file, UPSTREAM), "utf8")), ...(kept.standard ? [standard(kept.standard)] : [])].filter(Boolean);
}

const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = html => clean(html.replace(/<[^>]*>/g, "").replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi,
  (all, dec, hex, name) => dec ? String.fromCodePoint(+dec) : hex ? String.fromCodePoint(parseInt(hex, 16)) : entities[name] ?? all));

/** The notices of Rust's standard library: those of its own files, and those of each crate it is built with. */
export function rustNotices(sysroot) {
  const dir = join(sysroot, "share/doc/rust"), file = join(dir, "COPYRIGHT-library.html");
  const standard = id => { const f = join(dir, "licenses", id + ".txt"); return existsSync(f) ? clean(readFileSync(f, "utf8")) : undefined; };
  if (!existsSync(file)) return { standard, std: [], crates: new Map() };
  const html = readFileSync(file, "utf8");
  const [, own, crates] = /<h2 id="in-tree-files">([\s\S]*)<h2 id="out-of-tree-dependencies">([\s\S]*)/.exec(html);
  return {
    standard,
    std: [plain(own).replace(/\n[ \t]*\n(?:[ \t]*\n)*/g, "\n"), standard("Apache-2.0"), standard("MIT"), standard("Unicode-3.0"), standard("LLVM-exception")].filter(Boolean),
    crates: new Map(crates.split("<h3>").slice(1).map(part => {
      const [, name, version] = /([\w-]+?)-(\d[\w.+-]*)<\/h3>/.exec(part);
      return [name + " " + version, [...part.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map(m => plain(m[1]))];
    })),
  };
}

const latin1 = data => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("latin1");

/** What code of other crates an object has: crates by name (Rust's v0 symbols name the crate of everything instantiated here),
 * and packages by the path of their sources (panics). */
export function traces(data) {
  const text = latin1(data), names = new Set(), paths = new Set();
  for (const m of text.matchAll(/C(?:s[0-9A-Za-z]*_)(\d{1,2})_?([A-Za-z_]\w*)/g)) {
    const n = Number(m[1]);
    if (m[2].length >= n) names.add(m[2].slice(0, n));
  }
  for (const m of text.matchAll(/\/registry\/src\/[^/\0]+\/([\w.+-]+)\//g)) paths.add(m[1]);
  return { names, paths };
}

/**
 * The packages with code in each member. `members`: slot → members; `sources`: what lineage() knows of a member's origin, a
 * Cargo package id or `std:<crate>`. A crate of which nothing can be seen anywhere (its code is only ever inlined) counts for
 * whoever depends on it, and a third-party crate brings all it is built with: rather one too many. Never counted are
 * procedural macros and build or test dependencies: none of their code is in a program.
 */
export function memberPackages(members, sources, metadata, root = metadata.packages.find(p => p.name === "lith-prebuild").id) {
  const packages = new Map(metadata.packages.map(p => [p.id, p])), nodes = new Map(metadata.resolve.nodes.map(n => [n.id, n]));
  const macro = id => packages.get(id).targets.some(t => t.kind.includes("proc-macro"));
  const deps = id => nodes.get(id).deps.filter(d => d.dep_kinds.some(k => k.kind === null) && !macro(d.pkg)).map(d => d.pkg);
  const third = id => packages.get(id).source !== null;
  const byName = new Map(), byPath = new Map(), reached = new Set();
  const visit = id => { if (!reached.has(id)) { reached.add(id); deps(id).forEach(visit); } };
  visit(root);
  for (const id of reached) {
    const p = packages.get(id), lib = p.targets.find(t => t.kind.some(k => /lib$/.test(k)))?.name.replaceAll("-", "_") ?? p.name;
    if (!third(id)) continue;
    byName.set(lib, [...byName.get(lib) ?? [], id]);
    byPath.set(p.name + "-" + p.version, id);
  }
  const stdCrates = new Set([...sources.values()].filter(s => s.startsWith(STD + ":")).map(s => s.slice(STD.length + 1)));
  const seen = new Map();
  const visible = new Set();
  for (const list of members.values()) for (const m of list) {
    const from = sources.get(m), ids = new Set(from === undefined ? [] : [from]), { names, paths } = traces(m.data);
    for (const path of paths) if (byPath.has(path)) ids.add(byPath.get(path));
    for (const name of names) {
      for (const id of byName.get(name) ?? []) ids.add(id);
      if (stdCrates.has(name)) ids.add(STD + ":" + name);
    }
    for (const id of ids) visible.add(id);
    seen.set(m, { from, ids });
  }
  const whole = new Map();
  const closure = (id, all) => {
    const key = id + all;
    if (whole.has(key)) return whole.get(key);
    const out = new Set(), walk = x => { for (const d of deps(x)) if (third(d) && (all || !visible.has(d)) && !out.has(d)) { out.add(d); walk(d); } };
    walk(id);
    whole.set(key, out);
    return out;
  };
  const result = new Map();
  for (const [m, { from, ids }] of seen) {
    const out = new Set(ids);
    for (const id of ids) if (packages.has(id)) for (const d of closure(id, id === from && third(id))) out.add(d);
    result.set(m, out);
  }
  return result;
}

/** Notices for code built outside Cargo, grouped by the package whose build script wrote LICENSES-<what>.txt.
 * `messages`: Cargo's. */
export function carriedLicenses(messages) {
  const out = new Map();
  for (const m of messages) {
    if (m.reason !== "build-script-executed" || !existsSync(m.out_dir)) continue;
    const found = readdirSync(m.out_dir).filter(f => /^LICENSES-.+\.txt$/.test(f)).sort().flatMap(f => parseLicenses(readFileSync(join(m.out_dir, f), "utf8")));
    if (found.length > 0) out.set(m.package_id, found);
  }
  return out;
}

/** Collects what licenses.json holds: `add` per shard, then `json`. `cargoPackages`: those of `cargo metadata`, repeated ones allowed; `carried`: carriedLicenses(). Two shards or packages with the same text share it. */
export function licenseCatalog(cargoPackages, sysroot, rustVersion, carried = new Map()) {
  const packages = new Map(cargoPackages.map(p => [p.id, p])), rust = rustNotices(sysroot);
  const list = [], texts = [], numbers = new Map(), textNumbers = new Map(), sets = [], setNumbers = new Map(), shards = {};
  const text = t => { if (!textNumbers.has(t)) { textNumbers.set(t, texts.length); texts.push(t); } return textNumbers.get(t); };
  const component = (name, version, found) => {
    const key = name + " " + version;
    if (!numbers.has(key)) { numbers.set(key, list.length); list.push({ name, version, texts: found.map(text) }); }
    return numbers.get(key);
  };
  const cache = new Map();
  function components(id) {
    if (cache.has(id)) return cache.get(id);
    const out = [];
    if (id.startsWith(STD + ":")) {
      const crate = id.slice(STD.length + 1);
      out.push(component("Rust standard library", rustVersion, rust.std));
      for (const [key, found] of rust.crates) {
        const [name, version] = key.split(" ");
        if (name.replaceAll("-", "_") === crate) out.push(component(name, version, found));
      }
    } else {
      const p = packages.get(id), dir = dirname(p.manifest_path);
      // Not by `source`: a user's own crates have none either, and ours have one when they come from a registry
      if (p.repository === SOURCE) out.push(component("Typelith", p.version, [OWN_NOTICE]));
      else if (p.source !== null) out.push(component(p.name, p.version, crateTexts(p, rust.standard)));
      // What a crate of ours has of others: [package.metadata.licenses], "name version" = "file"
      for (const [key, file] of Object.entries(p.metadata?.licenses ?? {})) {
        const at = key.lastIndexOf(" ");
        out.push(component(key.slice(0, at), key.slice(at + 1), [clean(readFileSync(join(dir, file), "utf8"))]));
      }
      for (const c of carried.get(id) ?? []) out.push(component(c.name, c.version, c.texts));
    }
    cache.set(id, out);
    return out;
  }
  return {
    /** `rows`: the package ids of each member, in the order of the shard's symbol index. */
    add(shard, rows) {
      shards[shard] = rows.map(ids => {
        const set = JSON.stringify([...new Set([...ids].flatMap(components))].sort((a, b) => a - b));
        if (!setNumbers.has(set)) { setNumbers.set(set, sets.length); sets.push(JSON.parse(set)); }
        return setNumbers.get(set);
      });
    },
    json() {
      const missing = list.filter(p => p.texts.length === 0).map(p => p.name + " " + p.version);
      return { missing, text: JSON.stringify({ version: 1, texts, packages: list, sets, shards }) + "\n" };
    },
  };
}

