// No relative path may leave the repository once symlinks are resolved: a checkout has to work wherever it is put.
// No exceptions. Covers static imports / re-exports, dynamic import(), require(), new URL(.., import.meta.url) and Rust include_str! / include_bytes! / #[path].
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { nearestCargoDir, stripRustComments, stripTsComments } from './lex-strip.mjs';

import * as ts from '../lib/typescript.mjs';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'target', 'out', '.git', '.lake', 'build', 'dist']);
const JS_FILE = /\.(?:mjs|cjs|js|jsx|ts|mts|cts|tsx)$/;
const JS_SPEC = [
  /\b(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])(\.{1,2}\/[^'"]*|\.{1,2})\1/g,
  /\bimport\s*(['"])(\.{1,2}\/[^'"]*)\1/g,
  /\bimport\s*\(\s*(?:(['"])(\.{1,2}\/[^'"]*)\1|`(\.{1,2}\/[^`$]*)(?:`|\$\{))/g,
  /\brequire\s*\(\s*(?:(['"])(\.{1,2}\/[^'"]*)\1|`(\.{1,2}\/[^`$]*)(?:`|\$\{))/g,
  /\bnew\s+URL\s*\(\s*(?:(['"])(\.{1,2}\/[^'"]*)\1|`(\.{1,2}\/[^`$]*)(?:`|\$\{[^`]*`))\s*,\s*import\.meta\.url/g,
];
const RUST_MANIFEST_INCLUDE_RE = /\b(?:include_str|include_bytes|include)\s*!\s*\(\s*concat!\s*\(\s*env!\s*\(\s*"CARGO_MANIFEST_DIR"\s*\)\s*,\s*(?:r(#*))?"\/?(\.{1,2}\/[^"]*)"\1/g;
const RUST_REL_SPEC = [
  /\b(?:include_str|include_bytes|include)\s*!\s*\(\s*(?:r(#*))?"(\.{1,2}\/[^"]*)"\1/g,
  /#\[\s*path\s*=\s*(?:r(#*))?"(\.{1,2}\/[^"]*)"\1\s*\]/g,
];

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) yield* walk(join(dir, e.name)); }
    else if (e.isFile()) yield join(dir, e.name);
  }
}

/** realpath of the nearest existing ancestor, plus the not-yet-existing tail (a missing target still resolves lexically). */
function real(path) {
  let head = path, tail = '';
  while (!existsSync(head) && !isLink(head)) {
    const up = dirname(head);
    if (up === head) break;
    tail = join(head.slice(up.length + 1), tail);
    head = up;
  }
  return join(realpathSync.native(head), tail);
}
function isLink(p) { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }

/**
 * @param {string} labRoot absolute path of the repository
 * @returns {string[]} one line per escape: `file:line: spec -> resolved`
 */
export function crossRootEscapes(labRoot) {
  const lab = realpathSync(labRoot);
  const inside = target => target === lab || target.startsWith(lab + sep);
  const hits = [];
  for (const file of walk(lab)) {
    if (basename(file) === 'Cargo.toml') {
      const lines = readFileSync(file, 'utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        const clean = lines[i].replace(/#.*$/, '');
        for (const m of clean.matchAll(/\bpath\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {
          const spec = m[1] ?? m[2];
          if (!spec.startsWith('.') && !isAbsolute(spec)) continue;
          const target = real(resolve(dirname(file), spec));
          if (!inside(target)) hits.push(`${relative(lab, file)}:${i + 1}: ${spec} -> ${relative(dirname(lab), target) || '.'}`);
        }
      }
      continue;
    }
    if (/^(?:package|tsconfig(?:\..+)?)\.json$/.test(basename(file))) {
      for (const [spec, path] of configTargets(file, readFileSync(file, 'utf8'))) {
        const target = real(path);
        if (!inside(target)) hits.push(relative(lab, file) + ': ' + spec + ' -> ' + target);
      }
      continue;
    }
    const rust = file.endsWith('.rs');
    if (!rust && !JS_FILE.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    if (!rust && text.includes('<reference')) {
      const sf = ts.parse(file, text);
      for (const ref of sf.referencedFiles) {
        const spec = ref.fileName;
        const target = real(resolve(dirname(file), spec));
        if (inside(target)) continue;
        const line = sf.getLineAndCharacterOfPosition(ref.pos).line + 1;
        hits.push(`${relative(lab, file)}:${line}: ${spec} -> ${relative(dirname(lab), target) || '.'}`);
      }
    }
    const source = rust ? stripRustComments(text) : stripTsComments(text);
    if (rust) {
      RUST_MANIFEST_INCLUDE_RE.lastIndex = 0;
      const baseDir = nearestCargoDir(file, lab) ?? dirname(file);
      for (const m of source.matchAll(RUST_MANIFEST_INCLUDE_RE)) {
        const spec = m[2];
        const target = real(resolve(baseDir, spec));
        if (inside(target)) continue;
        const line = source.slice(0, m.index).split('\n').length;
        hits.push(`${relative(lab, file)}:${line}: ${spec} -> ${relative(dirname(lab), target) || '.'}`);
      }
    }
    for (const re of rust ? RUST_REL_SPEC : JS_SPEC) {
      re.lastIndex = 0;
      for (const m of source.matchAll(re)) {
        const spec = rust ? m[2] : (m[2] ?? m[3]);
        if (!spec) continue;
        const target = real(resolve(dirname(file), spec));
        if (inside(target)) continue;
        const line = source.slice(0, m.index).split('\n').length;
        hits.push(`${relative(lab, file)}:${line}: ${spec} -> ${relative(dirname(lab), target) || '.'}`);
      }
    }
  }
  return hits;
}

/** Every config that `file` inherits from, through packages too. */
function extendedConfigs(file, raw = ts.api().readConfigFile(file).config) {
  return [raw?.extends ?? []].flat().flatMap(spec => {
    const path = isAbsolute(spec) || spec.startsWith('.') ? resolve(dirname(file), spec) : findPackage(dirname(file), spec);
    const found = [path, path + '.json', join(path, 'tsconfig.json')].find(p => existsSync(p) && !lstatSync(realpathSync(p)).isDirectory());
    return found ? [found, ...extendedConfigs(found)] : [];
  });
}

function findPackage(dir, spec) {
  const at = join(dir, 'node_modules', spec), up = dirname(dir);
  return existsSync(at) || existsSync(at + '.json') || up === dir ? at : findPackage(up, spec);
}

// Read JSONC with TypeScript, including inherited baseUrl and the directory
// where paths was declared. Check even currently unmatched wildcard roots.
function configTargets(file, text) {
  const dir = dirname(file);
  const targets = [];
  function add(spec, base = dir) {
    if (typeof spec !== 'string') return;
    const path = spec.replace(/^!/, '').replace(/\$\{configDir\}/g, dir).split(/[*?]/)[0];
    targets.push([spec, resolve(base, path || '.')]);
  }
  if (basename(file) === 'package.json') {
    const pkg = JSON.parse(text);
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, spec] of Object.entries(pkg[key] ?? {})) {
        const path = spec.replace(/^(?:workspace|link|file|portal):/, '');
        if (spec.startsWith('file://')) add(fileURLToPath(spec));
        else if (isAbsolute(path) || path.startsWith('.') || /^(?:file|link|portal):/.test(spec)) add(path);
        else if (spec.startsWith('workspace:')) add('node_modules/' + name);
      }
    }
    function visit(value) {
      if (typeof value === 'string' && (value.startsWith('.') || isAbsolute(value))) add(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(visit);
    }
    for (const key of ['main', 'module', 'types', 'exports', 'imports', 'tsconfig']) visit(pkg[key]);
  } else {
    const { config: raw, error } = ts.api().readConfigFile(file);
    if (error) throw Error(error.text);
    // No file list: only the options matter here.
    const { options } = ts.api().parseJsonConfigFileContent({ ...raw, files: [], include: [] }, { configFileName: file });
    for (const dep of extendedConfigs(file, raw)) add(dep);
    for (const spec of [raw.extends].flat()) if (spec && (spec.startsWith('.') || isAbsolute(spec))) add(spec);
    for (const path of [options.baseUrl, options.rootDir, ...options.rootDirs ?? [], ...options.typeRoots ?? []]) add(path);
    for (const spec of Object.values(options.paths ?? {}).flat()) add(spec, options.baseUrl ?? options.pathsBasePath ?? dir);
    for (const spec of [...raw.files ?? [], ...raw.include ?? []]) add(spec);
    for (const ref of raw.references ?? []) add(ref.path);
  }
  return targets;
}
