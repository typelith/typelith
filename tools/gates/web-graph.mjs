// What a bundler for the browser reaches must not reach a macro: only `lith` expands them (docs/language/macros.md). The packages choose by the
// conditions of their exports and imports; this follows those of the browser.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { exported } from '../../packages/compiler/src/fe/spec/resources.ts';
import { importSpecifiers } from '../lib/typescript.mjs';

const lookup = (map, name) => map === undefined ? undefined : exported(map, name, ['browser', 'import']);

/** The source of a file: `dist` has the files of `src` or of the package, or those of several packages in directories of their names. */
function sourceOf(dir, target) {
  const built = target.startsWith('./dist/') ? target.slice('./dist/'.length) : undefined;
  const candidates = built === undefined ? [join(dir, target)] : [join(dir, 'src', built), join(dir, built), join(dirname(dir), built)];
  for (const file of candidates) {
    for (const name of [file, file.replace(/\.js$/, '.ts'), file.replace(/\.js$/, '.tsx'), file.replace(/\.mjs$/, '.mts')]) if (existsSync(name) && statSync(name).isFile()) return name;
  }
  return undefined;
}

/** `packages`: the directories of the packages. `found`: the ways from an entry to a macro, and what could not be followed, as lines of text. */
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
    if (dir === undefined) return ''; // a package from npm, or a module of Node
    const { exports } = manifestOf(dir), path = ['.', ...parts].join('/');
    const target = exports === undefined ? path : lookup(exports, path);
    return target ? sourceOf(dir, target) : undefined;
  };
  const queue = [];
  const visit = (file, via, what) => {
    if (file === undefined) found.push(`${via === undefined ? '' : relative(root, via) + ': '}${what} leads to no source`);
    if (file === undefined || seen.has(file) || !/\.[mc]?tsx?$|\.[mc]?js$/.test(file) || /\.d\.[mc]?ts$/.test(file)) return;
    seen.set(file, via);
    queue.push(file);
  };
  for (const dir of byName.values()) {
    const { exports } = manifestOf(dir);
    for (const key of exports === undefined || typeof exports === 'string' ? [] : Object.keys(exports)) {
      const target = lookup(exports, key);
      if (!target) continue;
      const what = relative(root, dir) + ' ' + key, [before, after] = target.split('*');
      if (after === undefined) visit(sourceOf(dir, target), undefined, what);
      else for (const name of readdirSync(join(dir, before), { recursive: true })) if (name.endsWith(after)) visit(join(dir, before, name), undefined, what);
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
      if (!isMacro) { visit(follow(file, literal.text), file, JSON.stringify(literal.text)); continue; }
      const way = [];
      for (let at = file; at !== undefined; at = seen.get(at)) way.unshift(relative(root, at));
      found.push(`${way.join(' -> ')} imports macros from ${JSON.stringify(literal.text)}`);
    }
  }
  return { found, files: queue.length };
}
