// The docs gate checks the repository's docs, never generated build output. Tracked files plus untracked files that are
// NOT ignored (a new doc not yet `git add`ed must still be checked) come from git; ignored trees (out/, target/, ...) are never
// scanned, so a toolchain prefix copy of a README cannot turn the gate red. Outside a git checkout
// it walks the tree and skips the build dirs by name. A broken link in a tracked .md still fails.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { stripMarkdownCode } from './lex-strip.mjs';

const SKIP = new Set(['node_modules', 'target', 'vendor']); // vendor: third-party docs are not ours

export function mdFiles(root) {
  const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md'], { cwd: resolve(root), encoding: 'utf8', maxBuffer: 64 << 20 });
  if (git.status === 0) {
    return [...new Set(git.stdout.split('\0').filter(Boolean))]
      .map(f => resolve(root, f))
      .filter(f => !relative(root, f).split(sep).some(s => SKIP.has(s) || s.startsWith('.')))
      .filter(f => existsSync(f)) // tracked but deleted in the work tree
      .sort();
  }
  const out = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if ((d === root && e.name === 'out') || SKIP.has(e.name) || e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) out.push(p);
    }
  };
  walk(root);
  return out;
}

export function linksOf(text) {
  const links = [];
  const cleaned = stripMarkdownCode(text);
  for (const m of cleaned.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) links.push(m[1]);
  return links;
}

// How a document that is read elsewhere, such as the readme of a package on npm, names a file of this repository
const HERE = /^https:\/\/github\.com\/typelith\/typelith\/(?:blob|tree)\/main\//;

/** One line per link to a file of the repository that does not exist, over every repository doc under `root`. */
export function brokenLinks(root, files = mdFiles(root)) {
  const problems = [];
  for (const file of files) {
    for (const link of linksOf(readFileSync(file, 'utf8'))) {
      if (link.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(link) && !HERE.test(link)) continue;
      const path = link.replace(HERE, '').split('#')[0];
      if (!existsSync(resolve(HERE.test(link) ? root : dirname(file), path))) problems.push(`broken link: ${relative(root, file)} → ${link}`);
    }
  }
  return problems;
}

/** Documents that sources name and that do not exist: `docs/<path>.md` in any tracked file but Markdown and tests. */
export function missingDocs(root) {
  const git = spawnSync('git', ['grep', '-noE', 'docs/[a-zA-Z0-9_/-]+\\.md', '--', ':!*.md', ':!*.test.mjs', ':!**/test/**', ':!tests/ext/**'], { cwd: resolve(root), encoding: 'utf8', maxBuffer: 64 << 20 });
  if (git.status !== 0) return [];
  return git.stdout.split('\n').filter(Boolean).flatMap(line => {
    const [, at, doc] = /^(.*?:\d+):(.*)$/.exec(line);
    return existsSync(resolve(root, doc)) ? [] : [`missing document: ${at} names ${doc}`];
  });
}
