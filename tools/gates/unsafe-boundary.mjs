#!/usr/bin/env node
// The unsafe boundary:
//   ① modules named by the rule must be `#![forbid(unsafe_code)]`: the root of crates/lith, the scheduling / reflection / entry modules of lith-runtime, src/ui/ of lapis;
//   ② cross-boundary FFI (external function declarations `extern "…" { … }`, `#[link(…)]`, calling external code through libc / objc2 / libloading) only in crates/lith-core and crates/lapis-host, with Metal device declarations limited to lapis-gpu/src/apple_metal.rs.
//      objc2 itself is the language runtime, which lith-core calls for `objc` of lith:ffi; the crates of frameworks (objc2-app-kit and so on) are not for it.
// The rules allow unsafe inside the runtime (object model, GC, isolates, the shared regions of the compositor thread) and it is not checked. Words in comments and string literals do not count.
//   node tools/gates/unsafe-boundary.mjs      checks, prints each violation (file:line and kind) and exits 1
import { balancedEnd, nearestCargoDir, stripRustComments } from './lex-strip.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SEAM = new Set(['lith-core', 'lapis-host']);
const ALLOWED_SEAM_CRATE_DIRS = new Set(['crates/lith-core', 'crates/lith-core/napi', 'crates/lapis-host']);
const ASM_EXEMPT_CRATES = new Set(['lith-runtime', 'lith-macros']);

/** Modules named by the rule that must forbid(unsafe_code) (relative to crates/); skipped (and printed) when the crate is not in the workspace. */
const FORBID = [
  'lith/src/lib.rs',
  'lith-inspector/src/lib.rs',
  'lith-dev-transport/src/lib.rs',
  'lapis-edit/src/lib.rs',
  'lith-runtime/src/scheduler.rs',
  'lith-runtime/src/reflect.rs',
  'lith-runtime/src/entry.rs',
  'lapis/src/ui/mod.rs',
];

/** Removes comments and the contents of string / character literals (newlines kept, line numbers unchanged). */
export function stripRust(text) {
  // Preserve the empty ABI literal used by the extern-block scanner.
  return stripRustComments(text, { blankStrings: true }).replace(/" +"/g, '""');
}

/** Module root must declare an unconditional `#![forbid(unsafe_code)]` (preceded only by whitespace or other `#![...]` inner attributes, never `#[cfg(...)]` or inside a block). */
export function hasUnconditionalForbidUnsafe(stripped) {
  let pos = 0;
  while (pos < stripped.length) {
    while (pos < stripped.length && /\s/.test(stripped[pos])) pos++;
    if (!stripped.startsWith('#!', pos)) return false;
    const open = stripped.indexOf('[', pos + 2);
    if (open < 0 || /\S/.test(stripped.slice(pos + 2, open))) return false;
    const close = balancedEnd(stripped, open, '[', ']');
    if (close < 0) return false;
    const inner = stripped.slice(open + 1, close).trim();
    if (/^forbid\s*\((?:[^()]*,\s*)?unsafe_code(?:\s*,[^()]*)?\)$/.test(inner)) return true;
    pos = close + 1;
  }
  return false;
}

const FFI = [
  { kind: 'extern block', re: /\bextern(?:\s+"[^"]*")?\s*\{/g },
  { kind: '#[link]', re: /#\s*\[\s*(?:link\s*\(|cfg_attr\s*\([^[\]]*\blink\s*\()/g },
  { kind: 'asm!', re: /\b(?:asm|global_asm)\s*!/g },
  { kind: 'libc', re: /(?:\blibc\s*::|\b(?:use|extern\s+crate)\s+(?:::\s*)?libc\b)/g },
  { kind: 'objc2', re: /(?:\bobjc2(?:_[a-z_]+)?\s*::|\b(?:use|extern\s+crate)\s+(?:::\s*)?objc2(?:_[a-z_]+)?\b)/g },
  { kind: 'windows-sys', re: /(?:\bwindows_(?:sys|core|metadata)\s*::|\b(?:use|extern\s+crate)\s+(?:::\s*)?windows_(?:sys|core|metadata)\b)/g },
  { kind: 'libloading', re: /(?:\blibloading\s*::|\b(?:use|extern\s+crate)\s+(?:::\s*)?libloading\b)/g },
];

function nearestCrateDir(root, file) {
  const stop = join(root, 'crates');
  const found = nearestCargoDir(file, stop, false) ?? join(stop, relative(stop, file).split(/[/\\]/)[0]);
  return relative(root, found).replace(/\\/g, '/');
}

function* rustFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'target' || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* rustFiles(p);
    else if (e.name.endsWith('.rs') || e.name === 'Cargo.toml') yield p;
  }
}

/** `root` is the repository root (tests pass a temporary one). */
export function check(root = defaultRoot) {
  const crates = join(root, 'crates');
  const problems = [];
  const notes = [];
  for (const rel of FORBID) {
    const file = join(crates, rel);
    if (!existsSync(join(crates, rel.split('/')[0]))) { notes.push(`(crates/${rel.split('/')[0]} is not in the workspace, skipping ${rel})`); continue; }
    if (!existsSync(file) || !hasUnconditionalForbidUnsafe(stripRust(readFileSync(file, 'utf8')))) {
      problems.push(`crates/${rel}: missing #![forbid(unsafe_code)] (a module named by the rule)`);
    }
  }
  for (const e of readdirSync(crates, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    for (const file of rustFiles(join(crates, e.name))) {
      if (file.endsWith('/Cargo.toml')) {
        if (SEAM.has(e.name) || e.name === 'lapis-gpu') {
          const deps = readFileSync(file, 'utf8').replace(/#.*$/gm, '');
          const denied = e.name === 'lapis-gpu' ? 'lapis|lapis-host' : e.name === 'lith-core' ? 'lapis(?:-[\\w-]+)?|objc2-[\\w-]+|accesskit(?:_[\\w-]+)?' : 'lapis|lapis-gpu|objc2(?:-[\\w-]+)?';
          if (new RegExp(`(?:^\\s*|dependencies\\.)["']?(?:${denied})["']?\\s*[.=\\]]|package\\s*=\\s*["'](?:${denied})["']`, 'm').test(deps))
            problems.push(`${relative(root, file)}: direct GUI dependencies and reverse dependencies are forbidden`);
        }
        continue;
      }
      const ownerCrateDir = nearestCrateDir(root, file);
      const isAllowedSeam = ALLOWED_SEAM_CRATE_DIRS.has(ownerCrateDir) || ownerCrateDir.startsWith('crates/lith-core/tests/');
      if (ownerCrateDir === 'crates/lapis-host') continue;
      const source = stripRust(readFileSync(file, 'utf8'));
      const rel = relative(root, file).replace(/\\/g, '/');
      const diagnostics = [];
      const rules = isAllowedSeam
        ? [{ kind: 'GUI FFI', re: /\b(?:lgm_|lith_(?:mac|ios|edit|a11y|text|darwin|platform_input)_|lapis_host\b|objc2_\w+\s*::)/g }]
        : ASM_EXEMPT_CRATES.has(e.name) ? FFI.filter(r => r.kind !== 'asm!') : FFI;
      for (const { kind, re } of rules) {
        for (const match of source.matchAll(re)) {
          if (kind === 'extern block') {
            const openBrace = match.index + match[0].length - 1;
            const closeBrace = balancedEnd(source, openBrace, '{', '}');
            if (closeBrace >= 0) {
              const body = source.slice(openBrace + 1, closeBrace);
              if (rel === 'crates/lapis-gpu/src/apple_metal.rs'
                && !/[{}]/.test(body)
                && body.split(';').every(decl => !decl.trim() || /^\s*fn lgm_\w+\s*\(/.test(decl))) continue;
              if (rel === 'crates/lith-abi/src/entries.rs'
                && /^\s*(?:pub fn \$name\(\$\(\$arg: \$ty\),\*\) -> \$ret;|pub static lithprog_info: ProgramInfo;)\s*$/.test(body)) continue;
            }
          }
          const line = source.slice(0, match.index).split('\n').length;
          diagnostics.push({ line, kind });
        }
      }
      for (const { line, kind } of diagnostics.sort((a, b) => a.line - b.line)) {
        if (kind === 'GUI FFI') problems.push(`${rel}:${line}: GUI is allowed only in crates/lapis-host`);
        else problems.push(`${rel}:${line}: ${kind} (FFI is allowed only in crates/${[...SEAM].join(' or crates/')})`);
      }
    }
  }
  return { problems, notes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { problems, notes } = check();
  for (const n of notes) console.log(n);
  if (problems.length === 0) {
    console.log('PASS  unsafe boundary: the named modules all forbid(unsafe_code); FFI is limited to lith-core, lapis-host and the Metal device declarations of lapis-gpu');
  } else {
    for (const p of problems) console.log(p);
    console.log(`FAIL  unsafe boundary: ${problems.length} places`);
    process.exitCode = 1;
  }
}
