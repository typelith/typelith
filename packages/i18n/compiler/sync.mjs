// .po sync and check: extract messages from the program's source (the same macro, collect mode) and update the .po of every catalog and non-source locale to match it:
//   - order of first appearance in the program (file path order, order within a file), the same as the build's id order;
//   - existing translations, translator comments (# …) and flags (#, fuzzy) are kept; #. is the macro's comment, #: lists the files that use the message (relative to package.json, without line numbers);
//   - entries no longer in the source are written as #~ (obsolete; the translation returns when the message does) and deleted with clean;
//   - the header of a new file is Language / MIME / Content-Type / X-Generator.
// check: a sync result that differs from disk is a stale catalog (I18N007), listed together with all catalog problems (I18N001–004).
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { catalogOf } from './config.mjs';
import { transformI18n, I18nError } from './transform.mjs';
import { configPaths, moduleReferences, parse, parseProblem } from './syntax.ts';
import { parsePo, writePo, entryKey, PoError } from '../src/po.ts';

const SOURCE = /(?<!\.d)\.[cm]?tsx?$/;
const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** The file that path points to (a .js spelling means .ts / .tsx, the extension may be omitted, it may be a directory); undefined if there is none. */
function resolveFile(path) {
  const js = /^(.*)\.([cm]?)jsx?$/s.exec(path);
  return [
    ...(js ? [`${js[1]}.${js[2]}ts`, `${js[1]}.tsx`, `${js[1]}.d.${js[2]}ts`] : []),
    path,
    ...['.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx', '.json', '.d.ts', '/index.ts', '/index.tsx', '/index.js'].map((end) => path + end),
  ].find(isFile);
}

/** The nearest `name` at or above dir. */
function nearest(dir, name) {
  for (;; dir = dirname(dir)) {
    const file = join(dir, name);
    if (isFile(file)) return file;
    if (dirname(dir) === dir) return undefined;
  }
}
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** Picks the key of table by the TypeScript and Node rules (exact first, then the longest `*` prefix): { key, star }, undefined when nothing matches. */
function matchPattern(table, specifier, kind) {
  if (Object.hasOwn(table, specifier)) return { key: specifier, star: '' };
  let best;
  for (const key of Object.keys(table)) {
    const at = key.indexOf('*');
    if (at < 0) continue;
    if (kind === 'imports' && (key.lastIndexOf('*') !== at || specifier.length < key.length)) continue;
    const [head, tail] = [key.slice(0, at), key.slice(at + 1)];
    if (specifier.length < head.length + tail.length || !specifier.startsWith(head) || !specifier.endsWith(tail)) continue;
    // Node breaks equal-prefix ties by key length. TypeScript keeps the first path.
    const prefix = best?.key.indexOf('*') ?? -1;
    if (at > prefix || (kind === 'imports' && at === prefix && key.length > best.key.length)) {
      best = { key, star: specifier.slice(at, specifier.length - tail.length) };
    }
  }
  return best;
}
/** All strings in one `imports` target: which condition applies is up to the build, so each counts as part of the program. */
const leaves = (target) => (typeof target === 'string' ? [target] : target === null || typeof target !== 'object' ? [] : Object.values(target).flatMap(leaves));

const PACKAGE = /^(?:@[\w-][\w.-]*\/)?[A-Za-z0-9][\w.-]*(?=\/|$)/;

/**
 * Files a non-relative specifier points to: `imports` of package.json (`#x`) and `paths` of tsconfig (including the referenced ones).
 * [] for an import by package name (not followed: that package has its own catalogs); undefined when it is an alias and no file is found.
 */
function resolveAlias(file, specifier, tsconfigs) {
  if (/^[a-z][a-z\d+.-]*:/i.test(specifier)) return []; // node:, lith:, virtual:
  const bare = specifier.replace(/\?.*$/s, '');
  if (bare.startsWith('#')) {
    const manifest = nearest(dirname(file), 'package.json');
    const imports = (manifest && readJson(manifest).imports) ?? {};
    const hit = matchPattern(imports, bare, 'imports');
    if (hit === undefined) return undefined;
    const targets = leaves(imports[hit.key]).map((t) => t.replaceAll('*', hit.star));
    const files = targets.filter((t) => t.startsWith('.')).map((t) => resolveFile(resolve(dirname(manifest), t))).filter((f) => f !== undefined);
    return files.length > 0 || targets.some((t) => !t.startsWith('.')) ? files : undefined;
  }
  const name = PACKAGE.exec(bare)?.[0];
  let alias = name === undefined; // `@/x`, `~/x`, `/x` cannot be package names
  for (const { paths, bases } of tsconfigs(file)) {
    const hit = matchPattern(paths, bare, 'paths');
    if (hit === undefined) continue;
    for (const base of bases) for (const target of paths[hit.key]) {
      const found = resolveFile(resolve(base, target.replaceAll('*', hit.star)));
      if (found === undefined) continue;
      const owner = nearest(dirname(found), 'package.json');
      return found.split(sep).includes('node_modules') || (name !== undefined && owner !== undefined && readJson(owner).name === name) ? [] : [found];
    }
    if (hit.key !== '*') alias = true;
  }
  if (!alias) return [];
  for (let dir = dirname(file); name !== undefined; dir = dirname(dir)) {
    if (existsSync(join(dir, 'node_modules', name))) return []; // when paths has no match TypeScript still looks for a package
    if (dirname(dir) === dir) break;
  }
  return undefined;
}

/** The tsconfig.json nearest to file and each one it references (Vite templates put paths in the latter). */
function tsconfigReader() {
  const read = new Map();
  return (file) => {
    const root = nearest(dirname(file), 'tsconfig.json');
    if (root === undefined) return [];
    if (!read.has(root)) {
      const all = new Map();
      const add = (path) => {
        const config = isFile(path) ? path : join(path, 'tsconfig.json');
        if (all.has(config) || !isFile(config)) return;
        all.set(config, configPaths(config));
        all.get(config).references.forEach(add);
      };
      add(root);
      read.set(root, [...all.values()]);
    }
    return read.get(root);
  };
}

/**
 * Closure of the entries through relative paths and aliases (resolveAlias), TypeScript sources sorted by path: imports, re-exports, dynamic imports and `new URL("…", import.meta.url)` (Worker modules).
 * errors are references that cannot be followed (I18N008) and syntax errors: with any of them the files still in the program are unknown, so catalogs must not be changed on that basis.
 */
export function programFiles(entries) {
  const seen = new Set();
  const errors = [];
  const queue = entries.map((e) => resolve(e));
  const tsconfigs = tsconfigReader();
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    const lease = parse(file, text);
    try {
      const report = (start, message) => {
        const p = lease.sourceFile.getLineAndCharacterOfPosition(start);
        errors.push(`${file}:${p.line + 1}:${p.character + 1}: ${message}`);
      };
      const broken = parseProblem(lease.sourceFile, file, text);
      if (broken) report(broken.start, broken.message);
      for (const { start, specifier, url } of moduleReferences(lease.sourceFile)) {
        if (specifier === undefined) {
          report(start, 'I18N008: import() needs a constant string: the messages of what it loads cannot be found');
          continue;
        }
        let targets;
        if (url || specifier.startsWith('.')) {
          const target = resolveFile(resolve(dirname(file), specifier.replace(/[?#].*$/s, '')));
          targets = target !== undefined ? [target] : url ? [] : undefined;
        } else targets = resolveAlias(file, specifier, tsconfigs);
        if (targets === undefined) report(start, `I18N008: '${specifier}' does not lead to a file`);
        else queue.push(...targets.filter((target) => SOURCE.test(target)));
      }
    } finally {
      lease.dispose();
    }
  }
  return { files: [...seen].sort(), errors };
}

/**
 * Extraction: runs the macro (collect mode) over every file. Returns { messages, problems, errors }: messages in program order, merged by key (files are the files that use it);
 * problems are catalog problems ({ code, severity, message, file, line, column }); errors are errors in the source (messages of I18nError thrown by the macro).
 */
export function extract(files, config) {
  const messages = [];
  const byKey = new Map();
  const problems = [];
  const errors = [];
  for (const file of files) {
    let r;
    try {
      r = transformI18n({ file, text: readFileSync(file, 'utf8'), collections: './__lith_macro_i18n.js' }, config, { collect: problems });
    } catch (e) {
      if (!(e instanceof I18nError)) throw e;
      errors.push(e.message);
      continue;
    }
    for (const c of r?.collections ?? []) {
      if (c.kind !== 'message') continue;
      let m = byKey.get(c.key);
      if (m === undefined) {
        m = { ...c, files: [] };
        byKey.set(c.key, m);
        messages.push(m);
      }
      if (!m.files.includes(file)) m.files.push(file);
      if (m.comment === undefined && c.comment !== undefined) m.comment = c.comment;
    }
  }
  return { messages, problems, errors };
}

function defaultHeader(locale) {
  return `Language: ${locale}\nMIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: 8bit\nX-Generator: @typelith/i18n\n`;
}

/**
 * The new text of each .po (per catalog and non-source locale): [{ file, locale, before (text on disk, undefined if none), after, added, obsolete }].
 * added: new msgids; obsolete: msgids that become obsolete now; deleted: number of entries removed from the file under clean.
 */
export function syncCatalogs(config, messages, { clean = false, files = [] } = {}) {
  const catalogs = new Map(); // catalog name → messages
  const fileOf = (name, locale) => join(config.configDir, name.replace('{locale}', locale));
  // A source file whose catalog exists but has no messages left is synced too.
  for (const f of files) {
    const name = catalogOf(config, f)?.name;
    if (name !== undefined && config.locales.some((l) => l !== config.sourceLocale && existsSync(fileOf(name, l)))) catalogs.set(name, []);
  }
  for (const m of messages) {
    if (!catalogs.has(m.catalog)) catalogs.set(m.catalog, []);
    catalogs.get(m.catalog).push(m);
  }
  const out = [];
  for (const [name, list] of [...catalogs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (const locale of config.locales) {
      if (locale === config.sourceLocale) continue;
      const file = fileOf(name, locale);
      const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
      if (before === undefined && list.length === 0) continue;
      let parsed = { header: undefined, entries: [], obsolete: [] };
      if (before !== undefined) {
        try {
          parsed = parsePo(before);
        } catch (e) {
          if (e instanceof PoError) throw new PoError(`${file}:${e.line}: ${e.message}`, e.line);
          throw e;
        }
      }
      const live = new Map(parsed.entries.map((e) => [entryKey(e.context, e.id), e]));
      const old = new Map(parsed.obsolete.map((e) => [entryKey(e.context, e.id), e]));
      const used = new Set();
      const added = [];
      const entries = list.map((m) => {
        const k = entryKey(m.context, m.id);
        used.add(k);
        const have = live.get(k) ?? old.get(k);
        if (!live.has(k)) added.push(m.id);
        return {
          context: m.context,
          id: m.id,
          str: have?.str ?? '',
          comments: have?.comments ?? [],
          extracted: m.comment !== undefined ? [m.comment] : [],
          references: m.files.map((f) => relative(config.configDir, f).split(sep).join('/')),
          flags: have?.flags ?? [],
        };
      });
      const gone = parsed.entries.filter((e) => !used.has(entryKey(e.context, e.id)));
      const unused = [...gone, ...parsed.obsolete.filter((e) => !used.has(entryKey(e.context, e.id)))];
      const obsolete = clean ? [] : unused;
      const after = writePo({ header: parsed.header ?? defaultHeader(locale), headerNotes: parsed.headerNotes, entries, obsolete });
      out.push({ file, locale, before, after, added, obsolete: gone.map((e) => e.id), deleted: clean ? unused.length : 0 });
    }
  }
  return out;
}

/** Writes the changed .po files; returns those written. */
export function writeCatalogs(results) {
  const written = [];
  for (const r of results) {
    if (r.before === r.after) continue;
    mkdirSync(dirname(r.file), { recursive: true });
    writeFileSync(r.file, r.after);
    written.push(r);
  }
  return written;
}
