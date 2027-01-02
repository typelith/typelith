// @typelith/compiler/fe/spec project spec, ModuleKey naming and the `lith:*` platform module table.
// the checker is the only authority on configuration and module resolution: lithConfig parses tsconfig (JSONC, extends, ${configDir}, files / include / exclude)
// and the program of the checker resolves import specifiers (lithModuleGraph). Only the Lith-specific duties stay here:
//   1. absolute source path → deterministic ModuleKey and file role; 2. the `lith:*` platform module table and the TSS0002 / TSS0005 / TSS1038 visibility checks;
//   3. native application modules `lith:native:<name>` derived from the liblith.a manifest (driver/project/app-modules.ts generates the declarations; registered here as platform modules visible only to the package the manifest names).
// No host built-in modules, no mutable module state.

import { sha256Utf8 } from "../../hir/shared/hash.ts";
import { makeModuleKey, type Sha256Hex, type ModuleKey } from "../../hir/ids.ts";
import {
  isPathUnderDir, isPosixAbsolute, posixBasename, posixDirname, posixExtname, posixJoin, posixNormalize,
  posixRelative, posixResolve,
} from "../../hir/tree/logical-path.ts";
import { parseManifest, record } from "./package-manifest.ts";
import type { FileRole, RawDiag, ReadonlyFileSystem } from "../base.ts";

export {
  isPathUnderDir, isPosixAbsolute, posixBasename, posixDirname, posixExtname, posixJoin, posixNormalize,
  posixRelative, posixResolve,
};

function realOf(fs: ReadonlyFileSystem, p: string): string {
  const norm = posixNormalize(p);
  return fs.fileExists(norm) || fs.directoryExists(norm) ? posixNormalize(fs.realpath(norm)) : norm;
}

// ---- `lith:*` platform module table (single source of truth for the checker paths, file roles, ModuleKey and visibility) ----

export type LibCapability = "core" | "web" | "lith" | "ffi";
/** `package`: a native application module `lith:native:<name>`; only files of package `ownerPackage` may import it. */
export type PlatformModuleVisibility = "public" | "toolchain" | "std-internal" | "package";

export interface PlatformModuleMeta {
  readonly specifier: string;
  readonly moduleKey: ModuleKey;
  readonly visibility: PlatformModuleVisibility;
  /** `compilerOptions.lib` capability that user code needs to import it */
  readonly requiredCapability?: LibCapability | undefined;
  /** Implementation or declaration file under stdRoot (the checker resolves to it through `paths`) */
  readonly stdRelPath?: string | undefined;
  /** Owning package of a native application module */
  readonly ownerPackage?: string | undefined;
}

const pub = (name: string, cap: LibCapability, rel: string): PlatformModuleMeta =>
  ({ specifier: `lith:${name}`, moduleKey: makeModuleKey("lith", name), visibility: "public", requiredCapability: cap, stdRelPath: rel });
const internal = (specifier: string, key: string, rel?: string): PlatformModuleMeta =>
  ({ specifier, moduleKey: makeModuleKey("lith", key), visibility: "std-internal", requiredCapability: "core", stdRelPath: rel });
export const PLATFORM_MODULE_TABLE: ReadonlyMap<string, PlatformModuleMeta> = new Map(
  [
    pub("archive", "lith", "src/lith/archive.ts"),
    pub("cli", "lith", "src/lith/cli.ts"),
    pub("compress", "lith", "src/lith/compress.ts"),
    pub("crypto", "lith", "src/lith/crypto.ts"),
    pub("dns", "lith", "src/lith/dns.ts"),
    pub("encoding", "lith", "src/lith/encoding.ts"),
    pub("ffi", "ffi", "src/lith/ffi.ts"),
    pub("fs", "lith", "src/lith/fs.ts"),
    pub("http", "web", "src/lith/http.ts"),
    pub("macro", "core", "src/lith/macro.ts"),
    pub("os", "lith", "src/lith/os.ts"),
    pub("path", "lith", "src/lith/path.ts"),
    pub("process", "lith", "src/lith/process.ts"),
    pub("quickjs", "lith", "src/lith/quickjs.ts"),
    pub("reflect", "lith", "src/lith/reflect.d.ts"),
    pub("scalar", "core", "src/lith/scalar.ts"),
    pub("serde", "lith", "src/lith/serde.ts"),
    pub("sockets", "lith", "src/lith/sockets.ts"),
    pub("storage", "lith", "src/lith/storage.ts"),
    pub("test", "lith", "src/lith/test.ts"),
    pub("worker", "lith", "src/lith/worker.ts"),
    { specifier: "lith:internal:jit", moduleKey: makeModuleKey("lith", "internal:jit"), visibility: "toolchain", stdRelPath: "src/lith/internal-jit.ts" } satisfies PlatformModuleMeta,
    // std internal (only std / platform roles may import): the declaration file holding the `declare module` ambient module.
    // internal-runtime.d.ts is generated (tools/gen.mjs rt); when it is missing the checker reports the resolution failure as usual.
    internal("lith:internal:compiler-test", "internal:compiler-test", "src/lith/internal-compiler-test.d.ts"),
    internal("lith:internal:runtime", "internal:runtime", "internal-runtime.d.ts"),
    internal("lith:internal:system", "internal:system", "internal-system.d.ts"),
    { ...internal("lith:internal:core", "internal:core", "primitives.d.ts"), moduleKey: makeModuleKey("std", "primitives.d.ts") },
  ].map((m) => [m.specifier, m] as const),
);

/** Specifier form of a native application module: `lith:native:<name>` as written by lith-macros (native.rs). */
const APP_SPECIFIER = /^lith:native:([A-Za-z0-9_-]+)$/;

export function isAppSpecifier(specifier: string): boolean {
  return specifier === "lith:internal:system" || APP_SPECIFIER.test(specifier);
}

/**
 * Platform module (including native application modules) specifier → ModuleKey: shared by front-end registration and the backend binding manifest entry (emit/runtime/m5-native-app.ts). Looks up the platform module table.
 */
export function nativeModuleKey(specifier: string): ModuleKey | undefined {
  const meta = PLATFORM_MODULE_TABLE.get(specifier);
  if (meta !== undefined) return meta.moduleKey;
  const m = APP_SPECIFIER.exec(specifier);
  return m === null ? undefined : makeModuleKey("lith", `native:${m[1]}`);
}

/**
 * System modules of the platform table and the native extensions registered by the manifest.
 * Rust allocates their classes (ObjectKind::Native / opaque handles), so the front end rejects user classes that extend them (TSS1085, findNativeBaseViolations in classes.ts).
 */
export function nativeAppModuleKeys(spec: Pick<ProjectSpec, "platformModules">): Set<ModuleKey> {
  const out = new Set<ModuleKey>();
  for (const meta of spec.platformModules.values()) if (isAppSpecifier(meta.specifier)) out.add(meta.moduleKey);
  return out;
}

/** A native application module the driver passes to the front end: specifier, generated declaration file (`declare module`) and its content hash (part of projectConfigHash). */
export interface AppModuleFile {
  readonly ownerPackage?: string | undefined;
  readonly specifier: string;
  readonly file: string;
  readonly hash: string;
}

export interface PackageOptions {
  /** The runtime can say how to obtain a provider it does not include. */
  readonly moduleHints?: ReadonlyMap<string, string> | undefined;
  /** The toolchain's own LLVM package root; the driver provides it from the prefix and JIT importers are limited by real path. */
  readonly llvmRoot?: string | undefined;
}

// ---- Project spec (built from the config the checker parsed) ----

/** std-internal global declaration files (script form; machine-types.d.ts is generated): the checker root files, role lib */
const STD_GLOBAL_REL_PATHS: readonly string[] = ["machine-types.d.ts", "assets.d.ts"];
/** std entry module: `export *` of all std implementation modules, a checker root file so all std exports are indexed */
const STD_ENTRY_REL_PATH = "src/index.ts";
/** Declaration files classified by lib directly under the std root (outside `lib/`) */
const STD_ROOT_LIB_REL_PATHS: readonly string[] = ["lib.d.ts", "types.d.ts"];
/**
 * Values of tsconfig `lib` are the lib file names the checker resolved (tsrs registers Lith's lib names in the checker's lib table:
 * `lith.web` / `web` → `lith.web.d.ts`, `lith` → the platform capability `lith`, which has no file). Default `["esnext", "lith.web", "lith"]`.
 */
const FFI_LIB = "lith.ffi";
const LITH_LIB = "lith";
const WEB_LIB_FILE = "lith.web.d.ts";
export const DEFAULT_LIB_FILES: readonly string[] = ["lib.esnext.d.ts", WEB_LIB_FILE, LITH_LIB];

/** std package root and its lib directory (normalized real paths) */
export function stdRootsOf(stdRoot: string, fs: ReadonlyFileSystem): { readonly stdRoot: string; readonly stdLibDir: string } {
  const root = realOf(fs, stdRoot);
  return { stdRoot: root, stdLibDir: posixJoin(root, "lib") };
}

/** Reply of lithConfig (the checker parses tsconfig.json, crates/lith-checker) */
export interface ParsedConfig {
  /** "" without tsconfig.json (only the lib closure is computed) */
  readonly configFile: string;
  readonly configFiles?: readonly string[] | undefined;
  readonly fileNames: readonly string[];
  /** Merged compile options in the API form createSnapshot accepts (enums as numbers, absolute paths) */
  readonly options?: Readonly<Record<string, unknown>> | undefined;
  /** `customConditions` for this target: "lith", the target's lith-<os> conditions, then the project's own (platformConditions) */
  readonly conditions: readonly string[];
  readonly errors: readonly RawDiag[];
  /** UTF-8 ranges of property names in the config file itself: "extends", "compilerOptions", "compilerOptions.<option>" */
  readonly spans: Readonly<Record<string, readonly [number, number]>>;
  /** Files of the selected libs in the std lib directory and their `/// <reference path>` closure (read by the checker's resolver, sorted): the checker root files */
  readonly libFiles: readonly string[];
}

export interface ProjectSpec {
  readonly independentEntries?: boolean | undefined;
  readonly projectRoot: string;
  /** What `@app/` in the name of a resource (an imported asset, a file a macro read) is relative to: the directory macros see */
  readonly resourceRoot: string;
  readonly stdRoot: string;
  readonly stdLibDir: string;
  readonly tsconfigPath?: string | undefined;
  /** Directory holding a temporary tsconfig (single entry and similar; normalized real path): option paths expanded inside it are normalized against it so random directory names do not break the cache */
  readonly tempConfigDir?: string | undefined;
  /** Compile options the checker parsed (API form); without tsconfig, the default configuration of required-options.ts */
  readonly compilerOptions: Readonly<Record<string, unknown>>;
  /** Declaration files of the selected libs and their reference closure (the checker root files, sorted) */
  readonly libFiles: readonly string[];
  readonly enabledCapabilities: ReadonlySet<LibCapability>;
  /** Module graph entries (normalized real paths, deduplicated, order kept) */
  readonly entryFiles: readonly string[];
  /** Platform module specifier → implementation file (the checker `paths`; includes declaration files of native application modules) */
  readonly platformFiles: ReadonlyMap<string, string>;
  /** Specifier → platform module (platform table plus this project's native application modules): used for ModuleKey, file role and import visibility */
  readonly platformModules: ReadonlyMap<string, PlatformModuleMeta>;
  /** Native application module specifier → content hash of its declaration (the project fingerprint uses it, not the path the driver wrote) */
  readonly appModuleHashes: ReadonlyMap<string, string>;
  readonly platformFileSet: ReadonlySet<string>;
  readonly stdGlobalFiles: readonly string[];
  readonly stdEntryFile?: string | undefined;
  /** Files classified by lib outside `lib/` under stdRoot (includes `stdGlobalFiles`) */
  readonly libFileSet: ReadonlySet<string>;
}

export interface ResolveProjectSpecOptions {
  readonly independentEntries?: boolean | undefined;
  readonly tsconfigPath?: string | undefined;
  /** Directory of the temporary tsconfig (single entry and similar): option paths expanded inside it are normalized against it */
  readonly tempConfigDir?: string | undefined;
  /** Project root (default: the tsconfig directory, else "/") */
  readonly projectRoot?: string | undefined;
  /** Default: the project root */
  readonly resourceRoot?: string | undefined;
  readonly stdRoot: string;
  /** Explicit entries (default: the tsconfig root files the checker parsed) */
  readonly entryFiles?: readonly string[] | undefined;
  /** Native application modules derived from the liblith.a manifest (given by the driver; empty without a toolchain) */
  readonly appModules?: readonly AppModuleFile[] | undefined;
}

const diagAt = (code: string, message: string, file: string): RawDiag => ({ code, message, file, utf8Pos: 0, utf8End: 0 });

/** Builds ProjectSpec from the config the checker parsed (lithConfig; without tsconfig `configFile` is "" and `options` is the default configuration of required-options.ts) */
export function buildProjectSpec(
  opts: ResolveProjectSpecOptions,
  config: ParsedConfig,
  options: Readonly<Record<string, unknown>>,
  fs: ReadonlyFileSystem,
): { readonly spec: ProjectSpec; readonly diagnostics: readonly RawDiag[] } {
  const diags: RawDiag[] = [];
  const { stdRoot, stdLibDir } = stdRootsOf(opts.stdRoot, fs);
  const paths = new Map<string, string>();
  const cachedReal = (path: string): string => {
    let value = paths.get(path);
    if (value === undefined) paths.set(path, value = realOf(fs, path));
    return value;
  };
  const configFile = config.configFile !== "" ? cachedReal(config.configFile) : undefined;
  const tempConfigDir = opts.tempConfigDir !== undefined ? cachedReal(opts.tempConfigDir) : undefined;
  const projectRoot = cachedReal(opts.projectRoot ?? (configFile !== undefined ? posixDirname(configFile) : "/"));

  // the checker resolves lib values (Lith's lib names are registered in its lib table); one without a file in std (such as dom) reports TSS0002.
  const capabilities = new Set<LibCapability>();
  const rawLibs = options["lib"];
  for (const lib of Array.isArray(rawLibs) ? (rawLibs as unknown[]).filter((x): x is string => typeof x === "string") : DEFAULT_LIB_FILES) {
    if (lib === LITH_LIB) {
      capabilities.add("lith");
    } else if (lib === FFI_LIB) {
      capabilities.add("ffi");
    } else if (fs.fileExists(posixJoin(stdLibDir, lib))) {
      capabilities.add(lib === WEB_LIB_FILE ? "web" : "core");
    } else {
      const name = lib.replace(/^lib\./, "").replace(/\.d\.ts$/, "");
      diags.push(diagAt("TSS0002", `Library '${name}' is not available in Typelith; use 'esnext', 'lith.web' (or 'web'), 'lith', and 'lith.ffi'.`, configFile ?? posixJoin(projectRoot, "tsconfig.json")));
    }
  }
  const libFiles = config.libFiles.map((f) => cachedReal(f)).sort();

  const platformFiles = new Map<string, string>();
  for (const [specifier, meta] of PLATFORM_MODULE_TABLE) {
    if (meta.stdRelPath !== undefined) platformFiles.set(specifier, cachedReal(posixJoin(stdRoot, meta.stdRelPath)));
  }
  const platformModules = new Map<string, PlatformModuleMeta>(PLATFORM_MODULE_TABLE);
  const appModuleHashes = new Map<string, string>();
  for (const app of opts.appModules ?? []) {
    const owner = APP_SPECIFIER.exec(app.specifier)?.[1];
    if (owner === undefined || platformModules.has(app.specifier)) {
      throw new Error(`native application module ${app.specifier}: invalid specifier or it clashes with a platform module`);
    }
    platformModules.set(app.specifier, {
      specifier: app.specifier, moduleKey: nativeModuleKey(app.specifier)!, visibility: "package", requiredCapability: "core", ownerPackage: app.ownerPackage ?? owner,
    });
    platformFiles.set(app.specifier, cachedReal(app.file));
    appModuleHashes.set(app.specifier, `${app.ownerPackage ?? owner}:${app.hash}`);
  }

  const entryFiles: string[] = [];
  const explicit = opts.entryFiles !== undefined;
  for (const raw of opts.entryFiles ?? config?.fileNames ?? []) {
    const abs = posixResolve(projectRoot, raw);
    if (explicit && !fs.fileExists(abs)) {
      diags.push(diagAt("TSS0001", `Entry file not found: '${abs}'.`, abs));
      continue;
    }
    const real = cachedReal(abs);
    if (!entryFiles.includes(real)) entryFiles.push(real);
  }

  const existing = (rels: readonly string[]): string[] =>
    rels.map((r) => posixJoin(stdRoot, r)).filter((f) => fs.fileExists(f)).map((f) => cachedReal(f));
  const stdGlobalFiles = existing(STD_GLOBAL_REL_PATHS);
  const stdEntry = existing([STD_ENTRY_REL_PATH]);
  const spec: ProjectSpec = {
    projectRoot,
    resourceRoot: opts.resourceRoot === undefined ? projectRoot : cachedReal(opts.resourceRoot),
    stdRoot,
    stdLibDir,
    tsconfigPath: configFile,
    tempConfigDir,
    compilerOptions: options,
    libFiles,
    enabledCapabilities: capabilities,
    independentEntries: opts.independentEntries,
    entryFiles,
    platformFiles,
    platformFileSet: new Set(platformFiles.values()),
    platformModules,
    appModuleHashes,
    stdGlobalFiles,
    stdEntryFile: stdEntry[0],
    libFileSet: new Set([...STD_ROOT_LIB_REL_PATHS.map((r) => cachedReal(posixJoin(stdRoot, r))), ...stdGlobalFiles]),
  };
  return { spec, diagnostics: diags };
}

/**
 * Metadata and diagnostic-output path options of the checker `core.CompilerOptions` that do not affect type checking or TIR output:
 * `configFilePath` is filled in by the checker for any tsconfig it parses; the single-entry temporary project is in a random directory each time,
 * so including it in the fingerprint would make the L1 TIR cache always miss. They do not enter `projectConfigHash`.
 */
const NON_SEMANTIC_CONFIG_OPTIONS: ReadonlySet<string> = new Set([
  "configFilePath", "generateCpuProfile", "generateTrace", "pprofDir", "project", "tsBuildInfoFile",
]);

/**
 * Semantic options of the checker `core.CompilerOptions` whose type is `tspath.Rooted*Path` (or an array of them) (`core/options_generated.go`;
 * absolute paths in the lithConfig reply). Values of `paths` are not included: they are the original text relative to `pathsBasePath` (or absolute after `${configDir}` expansion).
 */
const ROOTED_PATH_OPTIONS: ReadonlySet<string> = new Set([
  "baseUrl", "declarationDir", "outDir", "outFile", "pathsBasePath", "rootDir", "rootDirs", "typeRoots",
]);

/**
 * Fingerprint of the parts of the project that determine the program of the checker (compile options passed to the checker, lib root files, platform module paths, std globals and entry): part of the TIR
 * validityKey, so editing a tsconfig option (e.g. `noUnusedLocals`) re-emits TIR even for unchanged modules (--watch).
 * The key has no absolute workspace path or per-round temporary directory: path options are written relative to the project root (those inside `tempConfigDir` as
 * logical paths relative to it), and std / lib / platform files relative to stdRoot (their contents are covered by the driver's stdLibDts version item),
 * so the same project in another directory (another worktree, each temporary project of single-entry or corpus runs) gets the same fingerprint.
 */
export function projectConfigHash(spec: ProjectSpec, keys?: ModuleKeys): Sha256Hex {
  const tempRel = (p: string): string | undefined => {
    if (spec.tempConfigDir === undefined) return undefined;
    const norm = posixNormalize(p);
    if (norm === spec.tempConfigDir) return "<tempConfigDir>";
    return isPathUnderDir(spec.tempConfigDir, norm) ? `<tempConfigDir>/${posixRelative(spec.tempConfigDir, norm)}` : undefined;
  };
  const projectRel = (v: unknown): unknown => (typeof v === "string" ? (tempRel(v) ?? posixRelative(spec.projectRoot, v)) : v);
  const options: Record<string, unknown> = {};
  for (const k of Object.keys(spec.compilerOptions).sort()) {
    if (NON_SEMANTIC_CONFIG_OPTIONS.has(k)) continue;
    const v = spec.compilerOptions[k];
    if (k === "paths" && v !== undefined && v !== null) {
      const paths = v as Record<string, string[]>;
      const normalized: Record<string, string[]> = {};
      for (const name of Object.keys(paths).sort()) {
        normalized[name] = paths[name]!.map(p => !isPosixAbsolute(p) ? p : tempRel(p) ?? keys?.logicalPath(p) ?? posixRelative(spec.projectRoot, p));
      }
      options[k] = normalized;
    } else {
      options[k] = !ROOTED_PATH_OPTIONS.has(k) ? v : Array.isArray(v) ? v.map(projectRel) : projectRel(v);
    }
  }
  const stdRel = (f: string): string => posixRelative(spec.stdRoot, f);
  return sha256Utf8(
    JSON.stringify([
      options,
      ...(spec.independentEntries ? [spec.entryFiles.map(f => keys?.logicalPath(f) ?? projectRel(f))] : []),
      spec.libFiles.map(stdRel),
      [...spec.platformFiles].map(([specifier, f]) => [specifier, spec.appModuleHashes.get(specifier) ?? stdRel(f)]).sort(),
      spec.stdGlobalFiles.map(stdRel),
      spec.stdEntryFile === undefined ? "" : stdRel(spec.stdEntryFile),
    ]),
  );
}

/** File role: looks up the registered platform implementations and containment in the std directory; never guesses from the file name */
export function classifyFileRole(spec: ProjectSpec, absPath: string): FileRole {
  const norm = posixNormalize(absPath);
  if (spec.platformFileSet.has(norm)) return "platform";
  if (spec.libFileSet.has(norm) || isPathUnderDir(spec.stdLibDir, norm)) return "lib";
  if (isPathUnderDir(spec.stdRoot, norm)) return "std";
  return "user";
}

// ---- ModuleKey naming and import visibility ----

/**
 * Session-level ModuleKey namer (cached per instance):
 * - platform module implementation file → the table key (`lith:fs`);
 * - std and lib files under stdRoot → `std:<path relative to stdRoot>`;
 * - file owned by a package.json → `<package name | app>:<path relative to the package directory>` (nearest named package.json upward, not crossing node_modules);
 * - other files in the project → `app:<path relative to the project root>`; outside it → `app:ext/<relative path>`.
 */
export function packageRootKey(name: string, treeHash: string): string {
  return `@pkg/${name}@${treeHash.slice(0, 16)}`;
}

interface PackageManifest {
  readonly dir: string;
  readonly name: string | undefined;
  readonly type: string;
  readonly sideEffects: false | readonly string[] | undefined;
  /** `"lith": { "ffi": true }`: the package says its own files call C functions. */
  readonly ffi: boolean;
  readonly android: boolean;
}

export interface AndroidPackage {
  readonly dir: string;
  readonly entry: boolean;
  readonly conditions: readonly string[];
}

export class ModuleKeys {
  private readonly spec: ProjectSpec;
  private readonly fs: ReadonlyFileSystem;
  private readonly moduleHints: ReadonlyMap<string, string> | undefined;
  private readonly llvmRoot: string | undefined;
  private readonly platformByFile = new Map<string, PlatformModuleMeta>();
  // Scoped to this graph resolution. A subsequent snapshot rechecks symlinks.
  private readonly paths = new Map<string, string>();
  private readonly keys = new Map<string, ModuleKey>();
  private readonly manifests = new Map<string, PackageManifest | null>(); // detour-ok: replaces the package and tree-hash maps

  constructor(spec: ProjectSpec, fs: ReadonlyFileSystem, opts?: PackageOptions) {
    this.spec = spec;
    this.fs = fs;
    this.moduleHints = opts?.moduleHints;
    this.llvmRoot = opts?.llvmRoot === undefined ? undefined : realOf(fs, opts.llvmRoot);
    for (const [specifier, file] of spec.platformFiles) this.platformByFile.set(file, spec.platformModules.get(specifier)!);
  }

  private realPath(file: string): string {
    let path = this.paths.get(file);
    if (path === undefined) {
      path = realOf(this.fs, file);
      this.paths.set(file, path);
    }
    return path;
  }

  roleOf(file: string): FileRole {
    return classifyFileRole(this.spec, file);
  }

  /** Cache identity is separate from the public package namespace used by DefKey. */
  logicalPath(filePath: string): string {
    const file = this.realPath(filePath);
    if (isPathUnderDir(this.spec.stdRoot, file)) return "@std/" + posixRelative(this.spec.stdRoot, file);
    const pkg = this.packageOf(posixDirname(file));
    if (pkg !== null && !this.holdsProject(pkg.dir)) return `@pkg/${pkg.name}/${posixRelative(pkg.dir, file)}`;
    return "@app/" + posixRelative(this.spec.projectRoot, file);
  }

  keyOf(filePath: string): ModuleKey {
    const norm = this.realPath(filePath);
    let key = this.keys.get(norm);
    if (key !== undefined) return key;
    const role = this.roleOf(norm);
    const pkg = role === "std" || role === "lib" ? null : this.packageOf(posixDirname(norm));
    key =
      this.platformByFile.get(norm)?.moduleKey ??
      (role === "std" || role === "lib"
        ? makeModuleKey("std", posixRelative(this.spec.stdRoot, norm))
        : pkg !== null
          ? makeModuleKey(pkg.name, posixRelative(pkg.dir, norm))
          : isPathUnderDir(this.spec.projectRoot, norm)
            ? makeModuleKey("app", posixRelative(this.spec.projectRoot, norm))
            : makeModuleKey("app", `ext/${posixRelative(this.spec.projectRoot, norm)}`));
    this.keys.set(norm, key);
    return key;
  }

  /** Root directory of the package that owns `file` (the directory its ModuleKey's path is relative to); undefined outside a package. */
  packageDirOf(file: string): string | undefined {
    return this.packageOf(posixDirname(this.realPath(file)))?.dir;
  }

  /** An application without exports can declare requirements for its own program entry. */
  androidPackageOf(file: string): AndroidPackage | undefined {
    const path = this.realPath(file), pkg = this.packageOf(posixDirname(path));
    if (!pkg?.android) return undefined;
    const conditions = (this.spec.compilerOptions["customConditions"] as readonly string[] | undefined) ?? [];
    return { dir: pkg.dir, entry: this.spec.entryFiles.includes(path), conditions };
  }

  /** Package contract: only unobserved module initialization may be removed. */
  noSideEffects(file: string): boolean {
    const norm = this.realPath(file);
    const pkg = this.manifestOf(posixDirname(norm));
    if (pkg?.sideEffects === false) return true;
    if (pkg?.sideEffects === undefined) return false;
    const path = posixRelative(pkg.dir, norm);
    return !pkg.sideEffects.some((pattern) => sideEffectMatch(path, pattern));
  }

  /** The nearest package.json's `"type"`: TypeScript reads a file as ESM or CommonJS by it, so the TIR depends on it. */
  packageType(file: string): string {
    return this.manifestOf(posixDirname(this.realPath(file)))?.type ?? "";
  }

  /** `dir` is the project's own package or one around it. */
  private holdsProject(dir: string): boolean {
    return dir === this.spec.projectRoot || isPathUnderDir(dir, this.spec.projectRoot);
  }

  /**
   * The package that names the modules below `dir`. A package.json without a name inside another package (zod's `v4/core`, the
   * `{"type": …}` files of dual builds) only sets how files there are read: two of them would share every key.
   */
  private packageOf(dir: string): { readonly dir: string; readonly name: string; readonly ffi: boolean; readonly android: boolean } | null {
    let pkg = this.manifestOf(dir);
    for (let at = pkg; at !== null; at = this.manifestOf(posixDirname(at.dir))) {
      pkg = at; // without a named one around it the outermost counts, as "app"
      if (at.name !== undefined || this.holdsProject(at.dir)) break;
    }
    return pkg === null ? null : { dir: pkg.dir, name: pkg.name ?? "app", ffi: pkg.ffi, android: pkg.android };
  }

  private manifestOf(dir: string): PackageManifest | null {
    const cached = this.manifests.get(dir);
    if (cached !== undefined) return cached;
    let hit: PackageManifest | null = null;
    if (!dir.endsWith("/node_modules")) {
      const pkg = parseManifest(this.fs.readFileUtf8(posixJoin(dir, "package.json"))); // an unreadable one is not a package boundary
      if (pkg !== undefined) {
        const { name, type, sideEffects } = pkg;
        const lith = record(pkg.lith);
        hit = {
          dir: this.realPath(dir),
          name: typeof name === "string" && name.length > 0 ? name : undefined,
          type: typeof type === "string" ? type : "",
          sideEffects: sideEffects === false ? false : Array.isArray(sideEffects) && sideEffects.every((x) => typeof x === "string") ? sideEffects as string[] : undefined,
          ffi: lith?.["ffi"] === true,
          android: lith?.["android"] !== undefined,
        };
      } else {
        const parent = posixDirname(dir);
        hit = parent === dir ? null : this.manifestOf(parent);
      }
    }
    this.manifests.set(dir, hit);
    return hit;
  }

  /**
   * Visibility of one import of a user file (`target` is the file the checker resolved, "" if unresolved):
   * specifiers of the platform table follow their visibility level and `lib` capability (TSS1038 / TSS0005); importing std / lib / platform implementation files by path reports TSS1038.
   */
  checkImport(importer: string, specifier: string, target: string, utf8Pos: number, utf8End: number): RawDiag | undefined {
    const realImporter = this.realPath(importer);
    const at = (code: string, message: string): RawDiag => ({ code, message, file: importer, utf8Pos, utf8End });
    const meta = this.spec.platformModules.get(specifier);
    const hint = this.moduleHints?.get(specifier);
    if (meta === undefined && hint !== undefined) return at("TSS1038", hint);
    const resolved = target === "" ? undefined : this.platformByFile.get(this.realPath(target));
    if (resolved !== undefined && resolved !== meta && (meta !== undefined || resolved.visibility === "toolchain")) {
      return at("TSS1038", `Cannot import platform implementation '${resolved.specifier}' through '${specifier}'.`);
    }
    if (meta?.visibility === "toolchain") {
      if (this.llvmRoot !== undefined && isPathUnderDir(this.llvmRoot, realImporter)) return undefined;
      return at("TSS1038", `Module '${specifier}' is restricted to the toolchain LLVM package root.`);
    }
    const user = this.roleOf(realImporter) === "user";
    if (meta !== undefined) {
      if (meta.visibility === "package") {
        if (this.packageOf(posixDirname(realImporter))?.name === meta.ownerPackage) return undefined;
        return at("TSS1038", `Module '${specifier}' is the native module of package '${meta.ownerPackage}' and can only be imported by that package.`);
      }
      if (meta.visibility === "std-internal" && user) {
        return at("TSS1038", `Module '${specifier}' is an internal standard library module and cannot be imported by user code.`);
      }
      if (!user) return undefined;
      // A dependency says so in its package.json; the project's own files need `lib` in tsconfig.
      const declared = (): boolean => {
        const pkg = this.packageOf(posixDirname(this.realPath(realImporter)));
        return meta.requiredCapability === "ffi" && pkg !== null && pkg.ffi && !this.holdsProject(pkg.dir);
      };
      if (meta.requiredCapability !== undefined && !this.spec.enabledCapabilities.has(meta.requiredCapability) && !declared()) {
        return at("TSS0005", `Platform module '${specifier}' is not visible under current compilerOptions.lib; add '${meta.requiredCapability === "ffi" ? FFI_LIB : meta.requiredCapability}' to 'lib'.`);
      }
      return undefined;
    }
    if (target === "" || !user) return undefined;
    if (isPathUnderDir(posixJoin(this.spec.stdRoot, "macros"), this.realPath(target))) return undefined; // a macro program imports its macros
    const role = this.roleOf(this.realPath(target));
    if (role === "std" || role === "lib") {
      return at("TSS1038", `Cannot import internal standard library file '${specifier}' (${target}) from user code.`);
    }
    if (role === "platform") {
      return at("TSS1038", `Cannot bypass public specifier to directly import platform implementation '${specifier}' (${target}).`);
    }
    return undefined;
  }
}

/** Webpack-style package-relative globs; slashless patterns match at any depth. */
export function sideEffectMatch(path: string, pattern: string): boolean {
  let glob = pattern.startsWith("./") ? pattern.slice(2) : pattern;
  if (!glob.includes("/")) glob = "**/" + glob;
  // Syntax this does not read (classes, negation, extglobs, ranges, lone braces): the file may have side effects.
  if (/[[\]!\\]|[@?*+]\(|\{[^{},]*\}/.test(glob)) return true;
  let regex = "^";
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") { i++; regex += "(?:.*/)?"; }
      else regex += ".*";
    } else if (c === "*") regex += "[^/]*";
    else if (c === "?") regex += "[^/]";
    else if (c === "{") { braces++; regex += "(?:"; }
    else if (c === "}" && braces > 0) { braces--; regex += ")"; }
    else if (c === "," && braces > 0) regex += "|";
    else regex += /[\^$.+()|{}]/.test(c) ? "\\" + c : c;
  }
  return braces !== 0 || new RegExp(regex + "$").test(path);
}
