// What a bundler for the browser reaches must not reach a macro: only `lith` expands them (docs/language/macros.md). The packages choose by the
// conditions of their exports and imports; this follows those of the browser.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { exported } from '../../packages/compiler/src/fe/spec/resources.ts';
import { importSpecifiers } from '../lib/typescript.mjs';

const lookup = (map, name) => map === undefined ? undefined : exported(map, name, ['browser', 'import']);

/** The source of a file: what is published is built from `src`, file by file. */
function sourceOf(dir, target) {
  const path = join(dir, target), at = target.lastIndexOf('/src/');
  const candidates = target.startsWith('./dist/') ? [join(dir, 'src', target.slice('./dist/'.length)), ...(at < 0 ? [] : [join(dir, target.slice(at + 1))])] : [path];
  for (const file of candidates) {
    for (const name of [file, file.replace(/\.js$/, '.ts'), file.replace(/\.js$/, '.tsx'), file.replace(/\.mjs$/, '.mts')]) if (existsSync(name) && statSync(name).isFile()) return name;
  }
  return undefined;
}

/** `packages`: the directories of the packages. The ways from an entry to a macro, as lines of text. */
export function macrosInWebGraph(root, packages) {
  const byName = new Map(), found = [], seen = new Map();
  for (const dir of packages) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) byName.set(JSON.parse(readFileSync(file, 'utf8')).name, dir);
  }
  const manifestOf = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const ownerOf = file => packages.find(dir => file.startsWith(dir + '/'));
  const follow = (from, specifier) => {
    if (specifier.startsWith('.')) return sourceOf(dirname(from), './' + specifier);
    if (specifier.startsWith('#')) {
      const dir = ownerOf(from), target = dir && lookup(manifestOf(dir).imports, specifier);
      return target?.startsWith('.') ? sourceOf(dir, target) : target ? follow(from, target) : undefined;
    }
    const parts = specifier.split('/'), name = parts.splice(0, specifier.startsWith('@') ? 2 : 1).join('/'), dir = byName.get(name);
    if (dir === undefined) return undefined;
    const { exports } = manifestOf(dir), path = ['.', ...parts].join('/');
    const target = exports === undefined ? path : lookup(exports, path);
    return target ? sourceOf(dir, target) : undefined;
  };
  const queue = [];
  const visit = (file, via) => {
    if (file === undefined || seen.has(file) || !/\.[mc]?tsx?$|\.[mc]?js$/.test(file) || /\.d\.[mc]?ts$/.test(file)) return;
    seen.set(file, via);
    queue.push(file);
  };
  for (const dir of byName.values()) {
    const { exports } = manifestOf(dir);
    for (const key of exports === undefined || typeof exports === 'string' ? [] : Object.keys(exports)) {
      const target = key.includes('*') ? undefined : lookup(exports, key);
      if (target) visit(sourceOf(dir, target), undefined);
    }
  }
  const runtime = join(root, 'packages/web/src/modules');
  if (existsSync(runtime)) for (const name of readdirSync(runtime)) visit(join(runtime, name), undefined);
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i], text = readFileSync(file, 'utf8');
    for (const literal of importSpecifiers(file, text)) {
      const statement = literal.parent, clause = statement.importClause;
      if (clause?.isTypeOnly || statement.isTypeOnly) continue;
      const isMacro = statement.attributes?.attributes?.some(a => a.name.text === 'type' && a.value.text === 'macro') || literal.text === 'lith:macro';
      if (!isMacro) { visit(follow(file, literal.text), file); continue; }
      const way = [];
      for (let at = file; at !== undefined; at = seen.get(at)) way.unshift(relative(root, at));
      found.push(`${way.join(' -> ')} imports macros from ${JSON.stringify(literal.text)}`);
    }
  }
  return { found, files: queue.length };
}
