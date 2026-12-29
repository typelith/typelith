#!/usr/bin/env node
// Gate: every `lithrt_*` entry of crates/lith-abi/src/{entries,jit}.rs must be referenced by production code, else fail.
//
// A reference means (comments do not count):
// - the entry name `lithrt_x` in the TS sources of compiler and hosts (packages/{compiler/src,host-node/src,host-native/src,llvm/src});
// - the managed name imported by `import { … } from "lith:internal:runtime"` in std (packages/std/src) (after `lithrt_`, snake to camel case, managedName in rt-signature.ts);
// - non-test Rust code (crates/**, excluding entries.rs itself, the entries' own definition lines and `const _` signature checks, and tests / benches):
//   a whole file of a `mod x;` (including `#[path]`) marked `#[cfg(P)]` does not count when P implies test (`test`, `all(test, …)`, `any(test, …)` whose arms all contain test; `not(test)` is production code, see impliesTest), a `#[cfg(...test...)] mod x { … }` block does not count,
//   and the crate's tests/, benches/, examples/ directories do not count.
//
//   node tools/gates/rt-entries.mjs          prints unreferenced entries and exits 1
//   node tools/gates/rt-entries.mjs --list   reference counts of every entry (compiler / std / Rust)
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripRustComments, stripTsComments } from "./lex-strip.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function walk(dir, ext, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "target" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

export function managedName(symbol) {
  return symbol.slice(7).replace(/_([a-z0-9])/g, (m) => m.charAt(1).toUpperCase());
}

export function abiEntries(source) {
  return [...stripRustComments(source).matchAll(/=\s*fn\s+(lithrt_[a-z0-9_]+)\s*\(/g)].map((m) => m[1]);
}

/**
 * Whether a cfg predicate "implies test" (false whenever test is off, whatever the other atoms):
 *   test                      yes
 *   all(a, b, …)              any argument implies test
 *   any(a, b, …)              every argument implies test (an empty any() is always false, not counted)
 *   not(not(x))               same as x
 *   not(test) / not(other)    does not imply (not(test) is exactly production code)
 *   feature = "test" etc.     not the test atom (strings do not count)
 * An unparsable predicate is treated as not implying: rather count one reference too many than drop production code as test.
 */
export function impliesTest(predicate) {
  const toks = predicate.match(/"(?:[^"\\]|\\.)*"|[A-Za-z_][A-Za-z0-9_]*|[(),=]/g) ?? [];
  let pos = 0;
  const peek = () => toks[pos];
  // returns true / false; undefined means unknown syntax
  const parse = () => {
    const name = toks[pos++];
    if (name === undefined || !/^[A-Za-z_]/.test(name)) return undefined;
    if (peek() === "=") {
      pos++;
      pos++; // value (string)
      return false;
    }
    if (peek() !== "(") return name === "test";
    pos++;
    const args = [];
    while (peek() !== ")") {
      const a = parse();
      if (a === undefined) return undefined;
      args.push(a);
      if (peek() === ",") pos++;
      else if (peek() !== ")") return undefined;
    }
    pos++;
    if (name === "all") return args.some(Boolean);
    if (name === "any") return args.length > 0 && args.every(Boolean);
    if (name === "not") return false;
    return false;
  };
  // not(x) implies only when x itself is not(…): not(not(y)) ≡ y, needing one double negation elimination on the original predicate
  const simplified = predicate.replace(/\bnot\s*\(\s*not\s*\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)\s*\)/g, "$1");
  if (simplified !== predicate) return impliesTest(simplified);
  const r = parse();
  return r === true && pos === toks.length;
}

/** The test judgment of a one-line (or joined multi-line) `#[cfg(...)]` attribute. */
function testCfgAttr(attr) {
  const m = /^#!?\[cfg\(([\s\S]*)\)\]$/.exec(attr);
  return m !== null && impliesTest(m[1]);
}

/** Collects one complete attribute starting at lines[i] (`[` `]` balanced, may span lines); returns { text, end }. */
function readAttr(lines, i) {
  let text = "";
  let depth = 0;
  for (let k = i; k < lines.length; k++) {
    const t = lines[k].trim();
    text += (text === "" ? "" : " ") + t;
    for (const ch of t) {
      if (ch === "[") depth++;
      else if (ch === "]") depth--;
    }
    if (depth <= 0) return { text, end: k };
  }
  return { text, end: lines.length - 1 };
}

/** Production code of one Rust file (comments and test blocks removed), recording the test submodule files it declares into testFiles. */
export function rustProduction(file, testFiles) {
  const lines = stripRustComments(readFileSync(file, "utf8")).split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!/^#!?\[cfg\(/.test(t)) {
      out.push(lines[i]);
      continue;
    }
    const attr = readAttr(lines, i);
    if (!testCfgAttr(attr.text)) {
      out.push(lines[i]);
      continue;
    }
    // inner attribute `#![cfg(test)]`: the whole file is test code
    if (t.startsWith("#!")) return "";
    i = attr.end;
    let j = i + 1;
    let path;
    for (; j < lines.length; j++) {
      const a = lines[j].trim();
      const pm = /^#\[path\s*=\s*"([^"]+)"\]$/.exec(a);
      if (pm) path = pm[1];
      else if (!a.startsWith("#[") && a !== "") break;
    }
    const item = lines[j]?.trim() ?? "";
    const decl = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([a-z0-9_]+)\s*;$/.exec(item);
    if (decl) {
      const dir = dirname(file);
      const base = /(?:^|\/)(?:mod|lib|main)\.rs$/.test(file) ? dir : join(dir, file.slice(dir.length + 1, -3));
      if (path !== undefined) testFiles.add(resolve(dir, path));
      else {
        testFiles.add(join(base, `${decl[1]}.rs`));
        testFiles.add(join(base, decl[1], "mod.rs"));
      }
      i = j;
      continue;
    }
    // a signature that goes on over several lines has its body further down
    const opens = /\b(?:fn|impl)\b/.test(item) ? lines.slice(j).find((l) => /[{;]/.test(l)) : item;
    if (opens?.includes("{")) {
      // skip the whole block: count braces from the item line
      let depth = 0;
      let k = j;
      for (; k < lines.length; k++) {
        for (const ch of lines[k]) {
          if (ch === "{") depth++;
          else if (ch === "}") depth--;
        }
        if (depth <= 0 && k >= j && lines.slice(j, k + 1).join("").includes("{")) break;
      }
      i = k;
      continue;
    }
    // a single statement / field with cfg(test): skip only this line
    i = j;
  }
  return out.join("\n");
}

export function productionBodies(rustFiles) {
  const testFiles = new Set();
  // two passes: first collect test submodules, then read production files (submodules of test modules are tests too)
  const bodies = new Map();
  for (const f of rustFiles) bodies.set(f, rustProduction(f, testFiles));
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of rustFiles) {
      if (!testFiles.has(f)) continue;
      const dir = /(?:^|\/)mod\.rs$/.test(f) ? dirname(f) : f.slice(0, -3);
      for (const g of rustFiles) {
        if (!testFiles.has(g) && g.startsWith(dir + sep)) {
          testFiles.add(g);
          grew = true;
        }
      }
    }
  }
  for (const f of testFiles) bodies.delete(f);
  return bodies;
}

export function scan() {
  const entriesFile = join(root, "crates/lith-abi/src/entries.rs");
  const abiFiles = [entriesFile, join(root, "crates/lith-abi/src/jit.rs")];
  const entries = abiFiles.flatMap((f) => abiEntries(readFileSync(f, "utf8")));
  const tsFiles = ["packages/compiler/src", "packages/host-node/src", "packages/host-native/src", "packages/llvm/src"]
    .flatMap((d) => {
      try {
        return statSync(join(root, d)).isDirectory() ? [...walk(join(root, d), ".ts"), ...walk(join(root, d), ".mjs")] : [];
      } catch {
        return [];
      }
    });
  const ts = tsFiles.map((f) => stripTsComments(readFileSync(f, "utf8"))).join("\n");
  // std uses entries only through `import { … } from "lith:internal:runtime"`: count managed names in import specifiers (short names like `free` are not confused with ordinary identifiers)
  const stdNames = new Map();
  for (const f of walk(join(root, "packages/std/src"), ".ts")) {
    for (const m of stripTsComments(readFileSync(f, "utf8")).matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']lith:internal:runtime["']/g)) {
      for (const spec of m[1].split(",")) {
        const name = spec.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
        if (name !== "") stdNames.set(name, (stdNames.get(name) ?? 0) + 1);
      }
    }
  }
  const crateRoots = readdirSync(join(root, "crates")).map((c) => join(root, "crates", c));
  const rustFiles = crateRoots.flatMap((c) => {
    try {
      return walk(join(c, "src"), ".rs");
    } catch {
      return [];
    }
  });
  const bodies = productionBodies(rustFiles);
  const rust = rustFiles
    .filter((f) => !abiFiles.includes(f) && bodies.has(f))
    .map((f) => bodies.get(f))
    .join("\n");
  const count = (text, re) => {
    const counts = new Map();
    for (const [, name] of text.matchAll(re)) counts.set(name, (counts.get(name) ?? 0) + 1);
    return (name) => counts.get(name) ?? 0;
  };
  const inTs = count(ts, /\b(lithrt_\w+)/g);
  const inRust = count(rust, /\b(lithrt_\w+)/g);
  // definitions (`fn lithrt_x(`) and signature checks (`const _: LithrtXFn = lithrt_x;`) are not references
  const defs = count(rust, /\bfn\s+(lithrt_\w+)\s*[(<]/g);
  const checks = count(rust, /const\s+_\s*:[^=;]*=\s*(?:[a-z_:]*::)?(lithrt_\w+)\s*;/g);
  return entries.map((symbol) => ({
    symbol,
    compiler: inTs(symbol),
    std: stdNames.get(managedName(symbol)) ?? 0,
    rust: inRust(symbol) - defs(symbol) - checks(symbol),
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rows = scan();
  if (process.argv.includes("--list")) {
    for (const r of rows) console.log(`${r.symbol}\tcompiler=${r.compiler}\tstd=${r.std}\trust=${r.rust}`);
  }
  const dead = rows.filter((r) => r.compiler === 0 && r.std === 0 && r.rust <= 0);
  for (const r of dead) console.error(`rt-entries: ${r.symbol} has no production reference (compiler / std / non-test Rust): delete it or wire up a caller`);
  console.log(`rt-entries: ${rows.length} entries, ${dead.length} unreferenced (${relative(process.cwd(), join(root, "crates/lith-abi/src/entries.rs"))})`);
  // Let pending --list writes drain even when the reader is slower than the scan.
  process.exitCode = dead.length === 0 ? 0 : 1;
}
