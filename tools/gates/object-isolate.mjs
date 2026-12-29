// Object/, isolate/reflection.rs and isolate/output.rs must not read the thread-local current isolate (pass the isolate or the
// active unit range in as an argument; the entry layer does the identity check). One scan used by gates.mjs (whole tree,
// every run) and check-detour-diff.mjs (diff). Both pass an empty baseline: any read fails.
import { stripRustComments } from './lex-strip.mjs';

export const ISOLATE_ENTRIES = ['reflection', 'output'].map(name => `crates/lith-runtime/src/isolate/${name}.rs`);
export const OBJECT_DIR = 'crates/lith-runtime/src/object/';

/**
 * Number of `isolate::current*` reads in a Rust source: direct paths, `use ... isolate as x; x::current*`,
 * `isolate::{current*}`. `current*` is any item whose name starts with `current` (`current`, `current_reference`, ...): a
 * renamed wrapper around the thread-local read is the same read.
 */
export function isolateCurrentHits(text) {
  const code = stripRustComments(text);
  let n = (code.match(/\bisolate\s*::\s*current\w*/g) ?? []).length;
  n += (code.match(/\bisolate\s*::\s*\{[^}]*\bcurrent\w*/g) ?? []).length;
  let globImport = /\buse\b[^;]*\bisolate\s*::\s*\*/.test(code);
  const fnAliases = new Set();
  for (const m of code.matchAll(/\bisolate\s*::\s*current\w*\s+as\s+(\w+)/g)) if (m[1] !== '_') fnAliases.add(m[1]);
  for (const m of code.matchAll(/\bisolate\s*::\s*\{([^}]*)\}/g)) {
    for (const a of m[1].matchAll(/\bcurrent\w*\s+as\s+(\w+)/g)) if (a[1] !== '_') fnAliases.add(a[1]);
  }
  for (const m of code.matchAll(/\bisolate\s+as\s+(\w+)/g)) {
    const mod = m[1];
    n += (code.match(new RegExp(`\\b${mod}\\s*::\\s*current\\w*`, 'g')) ?? []).length;
    n += (code.match(new RegExp(`\\b${mod}\\s*::\\s*\\{[^}]*\\bcurrent\\w*`, 'g')) ?? []).length;
    if (new RegExp(`\\buse\\b[^;]*\\b${mod}\\s*::\\s*\\*`).test(code)) globImport = true;
    for (const a of code.matchAll(new RegExp(`\\b${mod}\\s*::\\s*current\\w*\\s+as\\s+(\\w+)`, 'g'))) if (a[1] !== '_') fnAliases.add(a[1]);
    for (const b of code.matchAll(new RegExp(`\\b${mod}\\s*::\\s*\\{([^}]*)\\}`, 'g'))) {
      for (const a of b[1].matchAll(/\bcurrent\w*\s+as\s+(\w+)/g)) if (a[1] !== '_') fnAliases.add(a[1]);
    }
  }
  if (globImport) n += (code.match(/(?<!::\s*)\bcurrent\w*\s*\(/g) ?? []).length;
  for (const alias of fnAliases) n += (code.match(new RegExp(`(?<!::\\s*)\\b${alias}\\s*\\(`, 'g')) ?? []).length;
  return n;
}

/** `files`: Map<lith-relative path, text> of checked runtime sources. Returns problems against `baseline` ({path: allowed hits}). */
export function objectIsolateReport(files, baseline) {
  const hits = {};
  for (const [path, text] of files) {
    const n = isolateCurrentHits(ISOLATE_ENTRIES.includes(path)
      ? text.replace(/\bsuper\s*::/g, 'isolate::') : text);
    if (n > 0) hits[path] = n;
  }
  const over = [], stale = [];
  for (const [path, n] of Object.entries(hits)) {
    const allowed = baseline[path] ?? 0;
    if (n > allowed) over.push(`${path}: ${n} isolate::current read(s), baseline ${allowed} (runtime entries must not read the TLS isolate)`);
  }
  for (const [path, allowed] of Object.entries(baseline)) {
    if ((hits[path] ?? 0) < allowed) stale.push(`${path}: baseline ${allowed} but ${hits[path] ?? 0} hit(s); lower the baseline (ratchet only shrinks)`);
  }
  return { hits, total: Object.values(hits).reduce((a, b) => a + b, 0), over, stale, problems: [...over, ...stale] };
}
