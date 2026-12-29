// Ratchets that report their baseline instead of hiding it: the baseline file lists the existing hits
// per file; a hit above the baseline (new file or higher count) fails, and so does a baseline entry that has shrunk
// without the file being lowered, so the numbers only go down and the summary always prints them.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { stripTsComments as stripComments } from './lex-strip.mjs';

export { stripComments };

export function walkFiles(dir, accept, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walkFiles(p, accept, out); }
    else if (accept(e.name)) out.push(p);
  }
  return out;
}

/** "the driver does not know Lapis" over every compiler-side package, code only, no word boundary (`lapisApp`, `isLapis`). */
export const LAPIS_SCOPES = ['packages/compiler/src', 'packages/host-node/src', 'packages/host-native/src', 'packages/llvm/src'];
export function lapisHits(root) {
  const hits = {};
  for (const scope of LAPIS_SCOPES) {
    for (const file of walkFiles(join(root, scope), n => /\.(?:ts|mjs|js)$/.test(n) && !/\.d\.ts$/.test(n))) {
      const n = (stripComments(readFileSync(file, 'utf8')).match(/lapis/gi) ?? []).length;
      if (n > 0) hits[relative(root, file)] = n;
    }
  }
  return hits;
}

export function ratchetReport(name, hits, baseline) {
  const problems = [];
  for (const [path, n] of Object.entries(hits)) {
    if (n > (baseline[path] ?? 0)) problems.push(`${path}: ${n} hit(s), baseline ${baseline[path] ?? 0}`);
  }
  for (const [path, allowed] of Object.entries(baseline)) {
    if ((hits[path] ?? 0) < allowed) problems.push(`${path}: baseline ${allowed} but ${hits[path] ?? 0} hit(s); lower the baseline file`);
  }
  const total = Object.values(hits).reduce((a, b) => a + b, 0);
  return { name, total, files: Object.keys(hits).length, problems };
}
