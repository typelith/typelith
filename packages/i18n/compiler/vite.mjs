// @typelith/i18n/vite: the macro host on the Web. The same syntax macro (transform.mjs) runs before Oxc (enforce: "pre", placed before @lapisui/compiler/vite,
// so the JSX rewritten from <Trans> then goes to the Lapis macro); the message catalog is served as a virtual module:
//   virtual:lith/i18n: the same generated code as the native collection module __lith_macro_i18n.ts (catalogModule: dense id constants + one message function table per locale).
//
// Configuration as in Typelith: the package.json nearest to the Vite root that has lith.locales (or the path given by option config).
// Dense ids depend on the messages of the whole program: at the start of development and build all ts/tsx under include (default root) that mention @typelith/i18n are scanned, and each later transform
// uses the same result (a hit when the text is equal); a changed file or .po recomputes its entry. The catalog is generated in file name order, so ids do not depend on transform order.
// No dependency on the vite package (the plugin is just an object); macro output is byte-identical to the lith-i18n path (only the collection module import path differs).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readConfig } from './config.mjs';
import { transformI18n, I18nError } from './transform.mjs';
import { catalogModule } from './index.mjs';
import { findConfig } from './cli.mjs';

export const CATALOG = 'virtual:lith/i18n';
// Looks like a path and ends in .ts, so Vite's TS transform (Oxc) handles it (ids starting with \0 do not enter plugin filters).
const RESOLVED = '/@typelith/i18n/catalog.ts';
const SOURCE = /\.[cm]?tsx?$/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target']);

/** May the file use the macro (cheap prefilter). */
export function mayUseI18n(text) {
  return text.includes('@typelith/i18n');
}

/**
 * @param {{ config?: string; include?: string[]; runtime?: string }} [options]
 *   config: package.json with lith.locales (default: searched upward from root); include: directories or files to scan (relative to root, default root);
 *   runtime: runtime package (default @typelith/i18n).
 */
export default function i18n(options = {}) {
  let root = process.cwd();
  let command = 'build';
  let config;
  let server;
  let emitted;
  const runtime = options.runtime ?? '@typelith/i18n';
  /** file → { text, stamp, result?, error? }; stamp: modification times of the .po files it read */
  const cache = new Map();
  const poStamp = (deps) => deps.map((d) => { try { return fs.statSync(d).mtimeMs; } catch { return -1; } }).join(',');
  const key = (e) => (e?.result ? JSON.stringify(e.result.collections) : '');

  const expandFile = (file, text) => {
    const have = cache.get(file);
    if (have && have.text === text && have.stamp === poStamp(have.deps)) return { entry: have, changed: false };
    let entry;
    const deps = new Set();
    try {
      const result = mayUseI18n(text) ? transformI18n({ file, text, collections: CATALOG }, config, { runtime, deps }) : undefined;
      entry = { text, result, deps: [...deps] };
    } catch (error) {
      if (!(error instanceof I18nError)) throw error;
      entry = { text, error, deps: [...deps] };
    }
    entry.stamp = poStamp(entry.deps);
    cache.set(file, entry);
    return { entry, changed: key(have) !== key(entry) };
  };
  const module = () => {
    const files = [...cache.keys()].sort().map((f) => cache.get(f)).filter((e) => e.result).map((e) => ({ collections: e.result.collections }));
    return catalogModule(files, config, { runtime });
  };
  const scan = () => {
    const files = [];
    const walk = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name)); }
        else if (SOURCE.test(e.name) && !e.name.endsWith('.d.ts')) files.push(path.join(dir, e.name));
      }
    };
    for (const item of options.include ?? [root]) {
      const at = path.resolve(root, item);
      if (fs.statSync(at, { throwIfNoEntry: false })?.isFile()) files.push(at);
      else walk(at);
    }
    for (const file of files) expandFile(file, fs.readFileSync(file, 'utf8'));
  };

  return {
    name: 'lith-i18n',
    enforce: 'pre',
    configResolved(c) {
      root = c.root;
      command = c.command;
      const file = options.config ? path.resolve(root, options.config) : findConfig(path.join(root, 'index.html'));
      if (file === undefined) throw new Error(`@typelith/i18n/vite: no package.json with "lith": { "locales": … } at or above ${root}`);
      config = readConfig(file);
    },
    configureServer(s) { server = s; },
    buildStart() {
      scan();
      emitted = undefined;
    },
    resolveId(id) {
      if (id === CATALOG || id === RESOLVED) return RESOLVED;
      return null;
    },
    load(id) {
      if (id !== RESOLVED) return null;
      for (const e of cache.values()) for (const d of e.deps) if (d.endsWith('.po')) this.addWatchFile?.(d);
      emitted = module();
      return emitted;
    },
    transform(code, id) {
      const file = id.split('?')[0];
      if (id.startsWith('\0') || file === RESOLVED || !SOURCE.test(file) || file.includes('/node_modules/')) return null;
      if (!mayUseI18n(code) && !cache.has(file)) return null;
      const { entry, changed } = expandFile(file, code);
      for (const dep of entry.deps) if (dep !== file) this.addWatchFile?.(dep);
      if (entry.error) this.error(entry.error.message);
      if (changed) catalogChanged.call(this, file);
      if (!entry.result) return null;
      for (const w of entry.result.warnings) this.warn(`${file}:${w.line}:${w.column}: ${w.code}: ${w.message}`);
      return { code: entry.result.code, map: entry.result.map };
    },
    handleHotUpdate(ctx) {
      // .po changed: recompute the files that use it (translation checks happen at call sites) and reload the catalog module
      if (!ctx.file.endsWith('.po')) return;
      for (const [file, e] of cache) if (e.deps.includes(ctx.file)) expandFile(file, e.text);
      catalogChanged.call(this, ctx.file);
    },
  };

  /** The catalog changed: in development invalidate the virtual module and reload the page; in a build, if it was already emitted, report an error (add the missed file to include). */
  function catalogChanged(file) {
    if (server) {
      const mod = server.moduleGraph.getModuleById(RESOLVED);
      if (mod) server.moduleGraph.invalidateModule(mod);
      server.ws?.send?.({ type: 'full-reload' });
      return;
    }
    if (command === 'build' && emitted !== undefined && module() !== emitted) {
      this.error(`@typelith/i18n/vite: ${file} changes the message catalog after ${CATALOG} was emitted; add its directory to the plugin's include`);
    }
  }
}
