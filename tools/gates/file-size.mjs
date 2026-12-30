#!/usr/bin/env node
// A single source file must not grow huge: compilation splits by ESM module (one module per unit), so file size determines unit size, parallelism and the cost of incremental rebuilds.
//   node tools/gates/file-size.mjs            check
// Rule: each .ts / .rs file has at most LIMIT lines, with no exemption registry.
// Not checked: third party (vendor), build outputs, generated files (*.gen.ts, .d.ts), the standard library declarations of packages/std/lib.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIMIT = 2000;
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SKIP_DIRS = new Set(['node_modules', 'target', 'build', 'vendor', '.git']);

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (relative(root, p) === 'packages/std/lib') continue;
      yield* walk(p);
    } else if (/\.(ts|rs)$/.test(e.name) && !/\.gen\.ts$|\.d\.ts$/.test(e.name)) yield p;
  }
}

export function measure() {
  const sizes = {};
  for (const top of ['packages', 'crates', 'tools']) {
    for (const file of walk(join(root, top))) {
      sizes[relative(root, file)] = readFileSync(file, 'utf8').split('\n').length;
    }
  }
  return sizes;
}

export function check() {
  const problems = [];
  for (const [file, lines] of Object.entries(measure())) {
    if (lines > LIMIT) problems.push(`${file}: ${lines} lines, over ${LIMIT} (split into small modules by responsibility)`);
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const problems = check();
  for (const p of problems) console.error(p);
  console.log(problems.length === 0 ? `PASS  no file over ${LIMIT} lines` : `FAIL  ${problems.length} problems`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
