import { balancedEnd } from "../tools/gates/lex-strip.mjs";
import { stripRust } from "../tools/gates/unsafe-boundary.mjs";
import { readFileSync } from "node:fs";

const gc = new URL("../crates/lith-runtime/src/gc/", import.meta.url);
const read = file => readFileSync(new URL(file, gc), "utf8");
const generated = "gc_kernel.gen.rs";
// All external references are qualified. Internal edges start at solve,
// including both calls to the shared worklist drain.
const edges = [
  ["collect.rs", "collect", "valid_candidate"],
  ["count.rs", "visit", "step_cascade_child", 2],
  ["count.rs", "sweep", "step_zct_sweep", 2],
  ["graph.rs", "plan", "solve"],
  ["graph.rs", "full", "verify", 1, "s"],
  ["graph.rs", "verify", "valid_candidate"],
  ["graph.rs", "full", "requeue step_cascade_child"],
  ["solver.rs", "validate_input", "subtract_weak"],
  ["solver.rs", "solve", "validate_input initial_root held_enabled classify_finalizer weak_drop"],
  ["solver.rs", "solve", "drain", 2],
  ["solver.rs", "drain", "held_enabled weak_enabled"],
  [generated, "weak_drop", "weak_enabled"],
];

// Strip #[test] and #[cfg(...test...)] items while preserving any production
// functions declared later in the same file.
export function rustProduction(text) {
  const src = stripRust(text);
  const attrRe = /#\s*\[\s*(?:test\b|cfg\s*\([^)\]]*\btest\b)[^\]]*\]/g;
  const ranges = [];
  for (let match; (match = attrRe.exec(src)) !== null;) {
    const start = match.index;
    let i = start + match[0].length;
    for (;;) {
      while (i < src.length && /\s/.test(src[i])) i++;
      const m = /^#\s*\[/.exec(src.slice(i));
      if (!m) break;
      const end = balancedEnd(src, i + m[0].length - 1, "[", "]");
      if (end < 0) break;
      i = end + 1;
    }
    let parens = 0, brackets = 0, sawEq = false;
    for (; i < src.length; i++) {
      const ch = src[i];
      if (ch === "(") parens++;
      else if (ch === ")" && parens > 0) parens--;
      else if (ch === "[") brackets++;
      else if (ch === "]" && brackets > 0) brackets--;
      else if (parens === 0 && brackets === 0) {
        if (ch === "=") sawEq = true;
        else if (ch === "{") {
          const end = balancedEnd(src, i, "{", "}");
          if (end < 0) { i = src.length; break; }
          i = end;
          if (!sawEq) { i++; break; }
        } else if (ch === ";") { i++; break; }
      }
    }
    ranges.push([start, i]);
    attrRe.lastIndex = i;
  }
  if (ranges.length === 0) return src;
  let out = "", cursor = 0;
  for (const [s, e] of ranges) { out += src.slice(cursor, s); cursor = e; }
  return out + src.slice(cursor);
}
export function rustBody(text, caller) {
  const signature = new RegExp("\\bfn\\s+" + caller + "\\b[^{]*\\{").exec(text);
  if (!signature) return "";
  const open = signature.index + signature[0].length - 1;
  const close = balancedEnd(text, open, "{", "}");
  return close < 0 ? "" : text.slice(open + 1, close);
}

function discarded(source, start, args) {
  const before = source.slice(0, start);
  if (/\blet\s+_\w*\s*(:[^=;]*)?=\s*$/.test(before)) return true;
  if (!/(^|[;{}])\s*$/.test(before)) return false;
  let i = args;
  for (let depth = 1; i < source.length && depth; i++) depth += source[i] === "(" ? 1 : source[i] === ")" ? -1 : 0;
  return /^\s*;/.test(source.slice(i));
}

export function checkGcConsumers(load = read) {
  const kernel = rustProduction(load(generated));
  const missing = [];
  const exported = new Set([...kernel.matchAll(/\bpub\s+fn\s+(\w+)/g)].map(m => m[1]));
  const reviewed = new Set();
  const mod = load("mod.rs");
  if (!/\bpub\s+mod\s+kernel\s*;/.test(rustProduction(mod)) || !/#\[path\s*=\s*"gc_kernel\.gen\.rs"\]\s*pub mod kernel;/.test(mod))
    missing.push("Missing generated GC module binding");
  for (const [file, caller, names, count = 1, receiver] of edges) {
    const local = file === generated || file === "solver.rs";
    const source = rustBody(file === generated ? kernel : rustProduction(load(file)), caller);
    for (const name of names.split(" ")) {

      const shell = ["solve", "validate_input", "drain"].includes(name);
      if (!shell && !receiver) reviewed.add(name);
      const path = receiver ? "\\b" + receiver + "\\s*\\.\\s*" : local ? "\\b" : shell ? "\\bsuper::solver::" : "\\bsuper::kernel::";
      // A kernel decides: its result thrown away (`let _ = f()`, a bare statement) is no consumption.
      const calls = [...source.matchAll(new RegExp(path + name + "\\s*\\(", "g"))]
        .filter(m => shell || receiver || !discarded(source, m.index, m.index + m[0].length));
      const destination = receiver ? file : shell ? "solver.rs" : generated;
      if (!(destination === generated ? exported.has(name) : rustBody(rustProduction(load(destination)), name)) || calls.length < count)
        missing.push("Missing production call: " + file + "#" + caller + " -> " + destination + "#" + name);
    }
  }
  for (const name of exported) if (!reviewed.has(name)) missing.push("Unreviewed GC export: " + name);
  return missing;
}

if (import.meta.main) {
  const errors = checkGcConsumers();
  if (errors.length) throw Error(errors.join("\n"));
}
