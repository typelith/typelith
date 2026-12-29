// Ecosystem sources. No package installs or upstream build scripts.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from '../lib/typescript.mjs';
import sources from '../../tests/ext/ecosystem/sources.json' with { type: 'json' };

const vendor = join(import.meta.dirname, '../../tests/ext/.vendor');
const cache = join(vendor, 'archives');
mkdirSync(cache, { recursive: true });
const work = mkdtempSync(join(vendor, 'stage-'));
const output = join(work, 'ecosystem');

function extract(id, { name, version, url, sha256 }) {
  const archive = join(cache, sha256 + '.tgz');
  const fresh = join(work, id + '.tgz');
  const file = existsSync(archive) ? archive : fresh;
  if (file === fresh) {
    execFileSync('curl', ['-fsSL', '--retry', '3', '--max-time', '120', '-o', fresh, url], { stdio: 'inherit' });
  }
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== sha256) {
    throw Error(name + ': SHA-256 mismatch, remove ' + file);
  }
  if (file === fresh) renameSync(fresh, archive);
  const dir = join(work, id);
  mkdirSync(dir);
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', dir]);
  const dest = join(output, id);
  mkdirSync(dest, { recursive: true });
  const license = existsSync(join(dir, 'LICENSE')) ? 'LICENSE' : 'LICENSE.md';
  cpSync(join(dir, license), join(dest, license));
  if (id === 'base' || id === 'fastest-levenshtein') {
    const entry = id === 'base' ? 'index.ts' : 'mod.ts';
    cpSync(join(dir, entry), join(dest, entry));
  } else {
    cpSync(join(dir, id === 'semver' ? 'semver' : 'src'), dest, {
      recursive: true, filter: path => !path.endsWith('_test.ts'),
    });
  }
  // Lith builds each entry with a fresh project without allowImportingTsExtensions.
  // Resolve .js to the corresponding TS source as in the original threejs port.
  for (const rel of readdirSync(dest, { recursive: true })) {
    if (!rel.endsWith('.ts')) continue;
    const path = join(dest, rel);
    const source = readFileSync(path, 'utf8');
    let text = source;
    for (const node of ts.importSpecifiers(path, source).reverse()) {
      const fileName = node.text;
      if (!fileName.startsWith('.') || !fileName.endsWith('.ts')) continue;
      const start = node.end - 1 - fileName.length;
      if (source.slice(start, start + fileName.length) !== fileName) throw Error('import offset: ' + path);
      text = text.slice(0, start) + fileName.slice(0, -3) + '.js' + text.slice(start + fileName.length);
    }
    if (text !== source) writeFileSync(path, text);
  }
  console.log(name, version, sha256);
}

function replace(file, before, after) {
  const path = join(output, file);
  const text = readFileSync(path, 'utf8');
  if (!text.includes(before)) throw Error('missing import in ' + file);
  writeFileSync(path, text.replace(before, after));
}

try {
  for (const [id, source] of Object.entries(sources)) extract(id, source);
  replace('hashes/utils.ts', "'@noble/hashes/crypto'", "'./crypto.js'");
  replace('fflate/index.ts', "'./node-worker'", "'./node-worker.js'");

  const target = join(vendor, 'ecosystem');
  rmSync(target, { recursive: true, force: true });
  renameSync(output, target);
} finally {
  rmSync(work, { recursive: true, force: true });
}
