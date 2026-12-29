// Emit/*.ts (.gen.ts excepted) and mir/m4-*.ts write no bare ABI magic numbers
// (use m5-abi.gen.ts). The rules cover the forms the reviews found that the first four regexes missed: header GEPs
// without `inbounds` or with an i32 offset, status compares, switch case literals, runtime-call integer arguments,
// hand-copied ABI constants (HOT_ABORTED_*, STACK_SENTINEL) and VAL_* spelled as 0..3.
// Any hit fails (the ratchet reached zero; abiLiteralProblems still takes a baseline for its unit tests).
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { stripRustComments, stripTsComments } from './lex-strip.mjs';

export const ABI_LITERAL_RULES = [
  ['val32-tag', /\b(?:2143289344|0x7fc00000)\b|\b(?:and|or|ashr|shl) i32 [^,`]+, (?:-2|[123])\b/i, 'bare Val32 tag, shift or NaN'],
  ['heap-ref-min', /icmp [a-z]+ i64 [^,`]+, 4096\b/, 'bare HEAP_REF_MIN (4096)'],
  ['type-id-mask', /\b16777215\b/, 'bare TYPE_ID_MASK (16777215)'],
  ['header-gep', /getelementptr (?:inbounds )?i8, ptr [^,`]+, i(?:32|64) \d+\b/, 'bare object header / payload byte offset (including forms without inbounds or with i32 offsets)'],
  ['array-kind', /\bARRAY_KIND_[A-Z]+\b/, 'hand-written ARRAY_KIND_* (use TYPE_VALUE_ARRAY / TYPE_NUMBER_ARRAY)'],
  ['status-compare', /icmp [a-z]+ i32 (?:%status[\w.]*|\$\{status\}), \d+\b|\bfailIf\([^)]*,\s*"\d+"\)/, 'bare STATUS_* comparison / status code argument (use STATUS_OK / STATUS_OVERFLOW / STATUS_OUT_OF_MEMORY …)'],
  ['switch-case-literal', /\[\s*i32 \d+, label %/, 'bare case number in switch (use TYPE_* / kind constants)'],
  ['runtime-call-literal', /@lithrt_[a-z0-9_]+\([^)]*\bi32 \d+\b/, 'bare integer argument in a runtime entry call (birth generation / radix / flags: use constants such as BIRTH_*)'],
  ['copied-abi-const', /\bexport const (?:HOT_ABORTED_[A-Z_]+|STACK_SENTINEL)\s*=\s*(?:0x[0-9a-fA-F]+|\d+)/, 'hand-copied ABI constant (move it to AbiSpec.lean and import it through m5-abi.gen.ts)'],
  ['val-literal', /\bret i64 [0-3]\b|icmp [a-z]+ i64 (?:%[\w.]+|\$\{[^}]+\}), [0-3]\b|\? "[0-3]" : "[0-3]"/, 'bare VAL_NULL / VAL_UNDEFINED / VAL_FALSE / VAL_TRUE (0..3)'],
];

// Scan every Rust file of lith-runtime across line breaks (notably matches! in gc/adopt). A literal in any
// alternative is a hit, even when its value differs from the current ABI. In the files below every numeric match
// arm is a brand and every ref_count compare is the stack sentinel. Elsewhere integer arms and small counts are
// ordinary code, so there the arm rule reads only brand matches and the count rule only sentinel-sized literals.
export const ABI_RUNTIME_FILES = ['object/mod.rs', 'object/bytes.rs', 'gc/adopt.rs', 'gc/debug.rs', 'gc/weak.rs', 'detached/tests.rs'];
const isTest = rel => /(?:^|[_/])tests(?:\.rs$|\/)/.test(rel);
const strict = rel => ABI_RUNTIME_FILES.some(f => rel.endsWith('/lith-runtime/src/' + f));
/** Bodies of `match` expressions over a brand (named in the scrutinee or in an arm), blanked elsewhere to keep line numbers. */
function brandMatches(source) {
  const keep = new Uint8Array(source.length);
  for (const m of source.matchAll(/\bmatch\b([^{;]*)\{/g)) {
    const start = m.index + m[0].length;
    let end = start;
    for (let depth = 1; end < source.length; end++) {
      if (source[end] === '{') depth++;
      if (source[end] === '}' && --depth === 0) break;
    }
    if (/brand/i.test(m[1]) || /\bSTD_BRAND_\w+[^{};]*=>/.test(source.slice(start, end))) keep.fill(1, start, end);
  }
  return source.replace(/[^\n]/g, (ch, i) => keep[i] ? ch : ' ');
}
const RUNTIME_RULES = [
  ['brand-arm', /(?:^|[{},])\s*(?:STD_BRAND_\w+\s*\|\s*)*\d\w*(?:\s*\|\s*(?:STD_BRAND_\w+|\d\w*))*\s*=>/gm, 'bare brand arm'],
  ['brand-tuple', /(?:^|[{},|])\s*\(\s*\d\w*\s*,[^()]*\)\s*(?:if\b[^=]*)?=>/gm, 'bare brand arm'],
  ['brand-pattern', /\bmatches!\s*\(\s*\w*brand\s*,\s*(?:STD_BRAND_\w+\s*\|\s*)*\d/g, 'bare brand match'],
  ['brand-flags', /\b\d\w*\s*<<\s*TYPE_STD_BRAND_SHIFT\b/g, 'bare brand flag'],
  ['brand-extract', /\.flags\s*&\s*(?:\d|TYPE_STD_BRAND_MASK\s*\)\s*>>\s*\d)/g, 'bare brand mask or shift'],
  ['brand-compare', /\b\w*brand\s*(?:==|!=)\s*(?!0\b)\d/g, 'bare brand comparison'],
  ['std-slot', /\b(?:slots|fields)\s*\.\s*add\s*\(\s*\d/g, 'bare std field slot', rel => strict(rel) || !isTest(rel)],
  // In bytes.rs a Slot cast addresses the std window. Other consumers also
  // cast arbitrary user records (including the synthetic adoption fixture).
  ['window-slot', /\bcast::<Slot>\(\)\s*\.\s*add\s*\(\s*\d/g, 'bare std field slot', rel => rel.endsWith('/object/bytes.rs')],
  ['runtime-copy', /\bconst\s+(?:STD_BRAND_\w+|STD_\w+_SLOT|STACK_SENTINEL)\s*:\s*\w+\s*=\s*\d/g, 'hand-copied ABI constant'],
  // Runtime tests build std objects by hand: the private window slots of a (Shared)ArrayBuffer, its state record and a
  // typed array are ABI. Slot 2 of the typed array fixture and every other record are the fixture's own layout.
  ['test-window', /\b(?:(?:\w+_)?(?:sab|ab)(?:_state)?|state|reply_state)\.add\(1\)\.cast::<Slot>\(\)\s*\.\s*add\s*\(\s*\d/g, 'bare std field slot', isTest],
  ['test-window', /\b(?:u8_arr|dst_u8|back)\.add\(1\)\.cast::<Slot>\(\)\s*\.\s*add\s*\(\s*(?!2\b)\d/g, 'bare std field slot', isTest],
  ['stack-count', /\.ref_count\s*(?:==|!=)\s*\d/g, 'bare stack count sentinel', strict],
  ['stack-count', /\.ref_count\s*(?:==|!=)\s*(?:0x[\da-f_]{5,}|[\d_]{5,})/gi, 'bare stack count sentinel', rel => !strict(rel)],
];

/** `// …` and block comments out via language-aware lexers; strings are kept (the rules look into emitted-IR string literals). */
function stripComments(text, isRust) {
  return isRust ? stripRustComments(text) : stripTsComments(text);
}

export function emitAbiFiles(root) {
  const files = [];
  const emitDir = join(root, 'packages/compiler/src/emit');
  for (const f of readdirSync(emitDir, { recursive: true }).sort()) if (f.endsWith('.ts') && !f.endsWith('.gen.ts')) files.push(join(emitDir, f));
  const mirDir = join(root, 'packages/compiler/src/mir');
  for (const f of readdirSync(mirDir, { recursive: true }).sort()) if (/(?:^|\/)m4-.*\.ts$/.test(f)) files.push(join(mirDir, f));
  const runtime = join(root, 'crates/lith-runtime/src');
  for (const f of readdirSync(runtime, { recursive: true }).sort()) if (f.endsWith('.rs')) files.push(join(runtime, f));
  return files;
}

/** { "<rel file>": { "<rule id>": count } } over the compiler and runtime consumers. */
export function scanAbiLiterals(root, files = emitAbiFiles(root)) {
  const hits = {};
  const lines = {};
  for (const p of files) {
    const rel = relative(root, p).replace(/\\/g, '/');
    const source = stripComments(readFileSync(p, 'utf8'), p.endsWith('.rs'));
    function record(id, line) {
      (hits[rel] ??= {})[id] = (hits[rel][id] ?? 0) + 1;
      (lines[`${rel}:${id}`] ??= []).push(line);
    }
    if (p.endsWith('.rs')) {
      let brands;
      for (const [id, re, , consumer] of RUNTIME_RULES) {
        if (consumer && !consumer(rel)) continue;
        const text = id === 'brand-tuple' || (id === 'brand-arm' && !strict(rel)) ? brands ??= brandMatches(source) : source;
        for (const m of text.matchAll(re)) record(id, source.slice(0, m.index + m[0].length).split('\n').length);
      }
    } else {
      source.split('\n').forEach((line, i) => {
        for (const [id, re] of ABI_LITERAL_RULES) if (re.test(line)) record(id, i + 1);
      });
    }
  }
  return { hits, lines };
}

/** Problems of the ratchet: growth is a finding, shrinkage without lowering the baseline is a finding. */
export function abiLiteralProblems(scan, baseline) {
  const problems = [];
  const what = Object.fromEntries([...ABI_LITERAL_RULES, ...RUNTIME_RULES].map(([id, , text]) => [id, text]));
  const files = new Set([...Object.keys(scan.hits), ...Object.keys(baseline)]);
  for (const f of [...files].sort()) {
    const ids = new Set([...Object.keys(scan.hits[f] ?? {}), ...Object.keys(baseline[f] ?? {})]);
    for (const id of [...ids].sort()) {
      const now = scan.hits[f]?.[id] ?? 0;
      const was = baseline[f]?.[id] ?? 0;
      if (now > was) problems.push(`${f}:${(scan.lines[`${f}:${id}`] ?? []).join(',')}: ${what[id] ?? id} (${now} occurrences, baseline ${was})`);
      else if (now < was) problems.push(`${f}: ${id} has only ${now} occurrences left but the baseline says ${was}: lower the baseline (it may only shrink)`);
    }
  }
  return problems;
}

export function checkEmitAbiLiterals(root) {
  return abiLiteralProblems(scanAbiLiterals(root), {});
}
