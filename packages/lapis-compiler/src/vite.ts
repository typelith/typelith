import { resolveTextResource } from "#resources";
import { recipeSpecifier, recipeContributions, manifestRecipes } from "./recipes.js";
// Web collections and JSX syntax lowering run before Vite processes the module.
import * as sys from "#sys";
import * as path from "#sys/path";
import { transform, candidateContributions, COLLECTIONS, TransformError } from "./transform.js";
import type { Contribution, MacroOptions, SourceMap, TransformOutput } from "./transform.js";
import { createContext } from "./context.js";
import type { TransformContext } from "./context.js";
import { resolveThemeFile, parseTheme } from "./theme.js";
import type { Theme } from "./theme.js";
import { createResolver } from "./macro/resolve.js";
import { mentionsAssets, packageDirOf } from "./assets.js";
import type { Dirent } from "./host/sys.js";
import { closeParser } from "../../i18n/compiler/syntax.ts";
import { formatLicenses, licenseProblems, packageLicenses } from "../../compiler/src/util/licenses.ts";

const CSS = COLLECTIONS + ".css";
const RESOLVED = "\0" + COLLECTIONS;
// a CSS virtual module cannot carry \0: Vite's CSS plugin only handles path-like ids ending in .css
const RESOLVED_CSS = "/@lapisui/styles.css";
const SOURCE = /\.[cm]?tsx?$/;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "out", "build", "target"]);

export interface LapisViteOptions {
  /** directories or files scanned for the collection (relative to Vite's root; default root) */
  include?: string[];
  /** path of lith.theme.ts (default: search upward from root; false: no theme) */
  theme?: string | false;
  /** module of the JSX runtime (default @lapisui/core/jsx-runtime) */
  runtime?: string;
  /** compiler runtime used by generated code (default @lapisui/core/compiler-runtime: mergeProps / hostProps of JSX expansion) */
  compilerRuntime?: string;
  /** dev checks of the class table (on under Vite serve by default) */
  dev?: boolean;
  /** app package directory the VFS paths of asset imports are relative to (default: directory of the nearest package.json to Vite's root) */
  assetRoot?: string;
}

/** Parts used of Vite's resolved config */
export interface ViteConfig {
  root: string;
  command: string;
}
/** Parts used of the hook plugin context (passed as this by Rollup / Vite) */
export interface HookContext {
  error(message: string): never;
  warn(message: string): void;
  addWatchFile?(file: string): void;
  emitFile?(file: { type: "asset"; fileName: string; source: string }): void;
}
/** What a build writes, as far as it is used here: chunks have modules, assets the files they come from, relative to the root. */
export interface ViteOutput {
  readonly modules?: Readonly<Record<string, { readonly renderedLength: number; readonly renderedExports?: readonly string[] }>>;
  readonly originalFileNames?: readonly string[];
}
/** Parts used by the dev server */
export interface ViteModuleNode {
  readonly id: string | null;
}
export interface ViteDevServer {
  moduleGraph: { getModuleById(id: string): ViteModuleNode | undefined; invalidateModule(mod: ViteModuleNode): void; invalidateAll(): void };
  ws?: { send?(payload: { type: string }): void };
}

/** Shape of a Vite plugin (independent of vite's types). */
export interface LapisVitePlugin {
  name: "lapis";
  enforce: "pre";
  configResolved(config: ViteConfig): void;
  configureServer(server: ViteDevServer): void;
  buildStart(this: HookContext): void;
  watchChange(this: HookContext, id: string, change?: { event: string }): void;
  resolveId(id: string): string | null;
  load(this: HookContext, id: string): string | null;
  transform(this: HookContext, code: string, id: string): { code: string; map: SourceMap } | null;
  generateBundle(this: HookContext, options: unknown, bundle: Readonly<Record<string, ViteOutput>>): void;
  closeBundle(): void;
}

/**
 * Can the file use the macro: it mentions lapis (a cheap prefilter; importing lapis sources by path has it in the path). This only decides whether to expand:
 * files not mentioning lapis (pure class constants) are still scanned, their string literals are class candidates, they are just not transformed.
 */
export function mayUseMacro(text: string): boolean {
  return text.includes("<") || text.includes("lapis") || mentionsAssets(text);
}

/** Expansion result of one file: the macro output, or candidates only (no mention of lapis), or the macro's error (rethrown at transform) */
interface Expanded {
  text: string;
  result?: TransformOutput | undefined;
  /** candidates only (code unchanged) */
  light?: Contribution[] | undefined;
  error?: TransformError | undefined;
}

const collectionsKey = (e: Expanded | undefined): string => {
  if (e === undefined) return "";
  if (e.result !== undefined) return JSON.stringify(e.result.collections);
  if (e.light !== undefined) return JSON.stringify(e.light);
  return "";
};

/** Plugin state (one per plugin object) */
class LapisVite {
  root: string = sys.cwd();
  command = "build";
  theme: Theme | undefined;
  themeFile: string | undefined;
  /** Theme and preset probes, including missing candidates whose creation can change resolution. */
  readonly themeTexts = new Map<string, string | undefined>();
  themeStale = false;
  themeLoaded = false;
  assetRoot: string | undefined;
  /** file to expansion result */
  readonly cache = new Map<string, Expanded>();
  ctx: TransformContext | undefined;
  server: ViteDevServer | undefined;
  emittedConstants: Map<string, number> | undefined;
  /** The candidates the styles were made from (build). */
  emittedCands: Set<string> | undefined;
  readonly resolve = createResolver(["import", "module"]);
  readonly options: LapisViteOptions;

  constructor(options: LapisViteOptions) {
    this.options = options;
  }

  /** The theme as its files are now. A change makes every expansion and the collection anew: they read it. */
  loadTheme(watch: (file: string) => void): void {
    const read = (file: string): string | undefined => sys.statSync(file, { throwIfNoEntry: false })?.isFile() === true ? sys.readFileSync(file, "utf8") : undefined;
    if (this.themeStale && (!this.themeLoaded || [...this.themeTexts].some(([file, text]) => read(file) !== text))) {
      this.themeLoaded = false;
      this.themeTexts.clear();
      this.cache.clear();
      this.ctx = undefined;
      const readText = (file: string): string | undefined => {
        if (this.themeTexts.has(file)) return this.themeTexts.get(file);
        const text = read(file);
        this.themeTexts.set(file, text);
        watch(file);
        return text;
      };
      // With a reader, resolveThemeFile takes a file under the entry directory.
      const at = resolveThemeFile({ entry: path.join(this.root, "_"), root: path.rootOf(this.root), theme: this.options.theme, base: this.root, readText });
      this.themeFile = at;
      const text = at === undefined ? undefined : this.themeTexts.get(at);
      // font imports in the theme resolve relative to the theme file, compile-time names relative to assetRoot, the run time uses Vite URLs
      this.theme = text === undefined ? undefined : parseTheme(text, { file: at, root: this.assetRoot, readText });
      this.themeLoaded = true;
    } else {
      for (const file of this.themeTexts.keys()) watch(file);
    }
    this.themeStale = false;
  }

  /** Before a module is made: the theme, when its files changed since. */
  refresh(hook: HookContext): void {
    if (!this.themeStale) return;
    this.loadTheme((file) => hook.addWatchFile?.(file));
    this.scan();
  }

  /** Expands a file (cache hit when the text is equal). changed: its collection entries changed (new file or different entries). Macro errors are cached too and rethrown at transform. */
  expandFile(file: string, text: string): { entry: Expanded; changed: boolean } {
    const have = this.cache.get(file);
    if (have !== undefined && have.text === text) return { entry: have, changed: false };
    let entry: Expanded;
    try {
      if (!mayUseMacro(text)) entry = { text, light: candidateContributions({ file, text }) };
      else {
        const options: MacroOptions = { collections: COLLECTIONS };
        if (this.options.runtime !== undefined) options.runtime = this.options.runtime;
        if (this.options.compilerRuntime !== undefined) options.compilerRuntime = this.options.compilerRuntime;
        if (this.theme !== undefined) options.theme = this.theme;
        if (this.themeFile !== undefined) options.themeFile = this.themeFile;
        if (this.assetRoot !== undefined) options.root = this.assetRoot;
        if (this.command === "build") options.release = true;
        // a recipe's extends names the installed @lapisui/kit manifest (S3), read only when a recipe extends one
        options.recipes = () => manifestRecipes(this.recipe());
        entry = { text, result: transform({ file, text, resolve: this.resolve, options }) };
      }
    } catch (error) {
      if (!(error instanceof TransformError)) throw error;
      entry = { text, error };
    }
    this.cache.set(file, entry);
    // entries unchanged (only other code changed): the collection need not be rebuilt
    const changed = collectionsKey(have) !== collectionsKey(entry);
    if (changed) this.ctx = undefined;
    return { entry, changed };
  }

  recipe(watch?: (file: string) => void): string | undefined {
    return resolveTextResource(recipeSpecifier, this.root, file => {
      watch?.(file);
      return sys.statSync(file, { throwIfNoEntry: false })?.isFile() ? sys.readFileSync(file, "utf8") : undefined;
    }, ["import"])?.text;
  }

  collection(): TransformContext {
    if (this.ctx !== undefined) return this.ctx;
    const ctx = createContext(this.theme);
    ctx.add(recipeContributions(this.recipe()));
    for (const file of [...this.cache.keys()].sort()) {
      const e = this.cache.get(file)!;
      if (e.result !== undefined) ctx.add(e.result.collections);
      else if (e.light !== undefined) ctx.add(e.light);
    }
    this.ctx = ctx;
    return ctx;
  }

  scan(): void {
    const files: string[] = [];
    const walk = (dir: string): void => {
      let entries: Dirent[];
      try {
        entries = sys.readdirEntriesSync(dir);
      } catch {
        return;
      }
      for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(path.join(dir, e.name));
        } else if (SOURCE.test(e.name) && !e.name.endsWith(".d.ts")) files.push(path.join(dir, e.name));
      }
    };
    for (const item of this.options.include ?? [this.root]) {
      const at = path.resolve(this.root, item);
      if (sys.statSync(at, { throwIfNoEntry: false })?.isFile() === true) files.push(at);
      else walk(at);
    }
    const todo: { file: string; text: string }[] = [];
    for (const file of files) {
      const text = sys.readFileSync(file, "utf8");
      if (this.cache.get(file)?.text !== text) todo.push({ file, text });
    }
    // parse file by file: measured, one round trip per file is faster than one batch parse
    for (const { file, text } of todo) this.expandFile(file, text);
  }

  /** What to write in vite.config for a source the scan missed: the directory of its package it lies under. */
  includeHint(file: string): string {
    const pkg = packageDirOf(path.dirname(file));
    const parts = pkg === undefined ? [] : path.relative(pkg, file).split(/[\\/]/);
    const dir = pkg === undefined ? path.dirname(file) : parts.length > 1 ? path.join(pkg, parts[0]!) : pkg;
    return "in vite.config write lapis({ include: " + JSON.stringify([...this.options.include ?? ["."], path.relative(this.root, dir).replace(/\\/g, "/")]) + " })";
  }

  /** The collection changed (a new file or a file's entries changed): in dev invalidate both virtual modules and reload the page; in a build constants already emitted cannot change */
  collectionsChanged(hook: HookContext, file: string): void {
    const server = this.server;
    if (server !== undefined) {
      for (const id of [RESOLVED, RESOLVED_CSS]) {
        const mod = server.moduleGraph.getModuleById(id);
        if (mod !== undefined) server.moduleGraph.invalidateModule(mod);
      }
      server.ws?.send?.({ type: "full-reload" });
      return;
    }
    // the styles are out already: a written class that only now turns up would have none
    const styled = this.emittedCands;
    if (this.command === "build" && styled !== undefined) {
      const c = this.collection();
      for (const word of [...c.literals.keys()].flatMap((literal) => literal.split(/\s+/)))
        if (!styled.has(word) && c.reg.isClass(word)) hook.error(`lapis: ${file} adds the class "${word}" after the styles were emitted; ${this.includeHint(file)}`);
    }
    const emitted = this.emittedConstants;
    if (this.command === "build" && emitted !== undefined) {
      const c = this.collection();
      for (const [name, value] of c.constants)
        if (emitted.get(name) !== value) hook.error(`lapis: ${file} adds collection entries after ${COLLECTIONS} was emitted; ${this.includeHint(file)}`);
    }
  }
}

/**
 * include: directories or files to scan (default Vite's root); theme: path of lith.theme.ts (default: search upward from root, false for no theme);
 * assetRoot names asset collections and checks cross-package imports. Defaults to the package directory nearest to Vite's root.
 */
export default function lapis(options: LapisViteOptions = {}): LapisVitePlugin {
  const s = new LapisVite(options);
  return {
    name: "lapis",
    enforce: "pre",
    configResolved(config: ViteConfig): void {
      s.root = config.root;
      s.command = config.command;
      s.assetRoot = options.assetRoot !== undefined ? path.resolve(s.root, options.assetRoot) : (packageDirOf(s.root) ?? s.root);
      s.themeLoaded = false;
      s.themeStale = true;
      s.loadTheme(() => {});
    },
    configureServer(server: ViteDevServer): void {
      s.server = server;
    },
    buildStart(this: HookContext): void {
      s.themeStale = true;
      s.loadTheme(file => this.addWatchFile?.(file));
      s.recipe(file => this.addWatchFile?.(file));
      s.emittedConstants = undefined;
      s.emittedCands = undefined;
      s.scan();
    },
    // a development server starts once: read the changed theme when the next module asks, so that its error is that module's
    watchChange(this: HookContext, id: string, change?: { event: string }): void {
      // a deleted source takes its collection entries (and its asset imports) with it
      if (change?.event === "delete" && s.cache.delete(id)) {
        s.ctx = undefined;
        s.collectionsChanged(this, id);
      }
      if (!s.themeTexts.has(id)) return;
      s.themeStale = true;
      s.server?.moduleGraph.invalidateAll();
      s.server?.ws?.send?.({ type: "full-reload" });
    },
    resolveId(id: string): string | null {
      if (id === COLLECTIONS) return RESOLVED;
      if (id === CSS || id === RESOLVED_CSS) return RESOLVED_CSS;
      return null;
    },
    load(this: HookContext, id: string): string | null {
      if (id === RESOLVED || id === RESOLVED_CSS) s.refresh(this);
      if (id === RESOLVED) {
        const c = s.collection();
        s.emittedConstants = new Map(c.constants);
        return options.dev === undefined ? c.webModule("@lapisui/core/compiler-runtime", { css: CSS }) : c.webModule("@lapisui/core/compiler-runtime", { css: CSS, dev: options.dev });
      }
      if (id === RESOLVED_CSS) {
        const c = s.collection();
        s.emittedCands = new Set(c.cands);
        return c.cssModule();
      }
      return null;
    },
    transform(this: HookContext, code: string, id: string): { code: string; map: SourceMap } | null {
      const file = id.split("?")[0] ?? id;
      if (id.startsWith("\0") || !SOURCE.test(file) || file.includes("/node_modules/")) return null;
      s.refresh(this);
      const { entry, changed } = s.expandFile(file, code);
      if (entry.error !== undefined) this.error(entry.error.message);
      const result = entry.result;
      // a file not mentioning lapis: candidates only, code unchanged
      if (result === undefined) {
        if (changed) s.collectionsChanged(this, file);
        return null;
      }
      for (const w of result.warnings) this.warn(`${file}:${w.line}:${w.column}: ${w.message}`);
      for (const dep of result.deps) if (dep !== file) this.addWatchFile?.(dep);
      if (changed) s.collectionsChanged(this, file);
      return { code: result.code, map: result.map };
    },
    // licenses.txt: the npm packages in the chunks and assets (`licenses()` of @lapisui/app/licenses reads it)
    generateBundle(_options, bundle): void {
      const modules = Object.values(bundle).flatMap(chunk => Object.entries(chunk.modules ?? {})).filter(([id]) => !id.startsWith("\0")).map(([id, m]) => {
        const file = id.replace(/[?#].*$/, "");
        return { file, uses: (name: string | undefined): boolean => name === undefined ? m.renderedLength > 0 || file.endsWith(".css") : m.renderedExports?.includes(name) !== false };
      });
      const assets = Object.values(bundle).flatMap(asset => asset.originalFileNames ?? []).map(file => ({ file: path.resolve(s.root, file), uses: (name: string | undefined): boolean => name === undefined }));
      const { components, undeclared } = packageLicenses({ exists: sys.existsSync, readText: file => sys.readFileSync(file, "utf8"), list: sys.readdirSync }, [...modules, ...assets]);
      for (const problem of licenseProblems(components, undeclared)) this.warn(problem);
      this.emitFile?.({ type: "asset", fileName: "licenses.txt", source: formatLicenses(components) });
    },
    // the end of a build, and the close of a dev server
    closeBundle: closeParser,
  };
}
