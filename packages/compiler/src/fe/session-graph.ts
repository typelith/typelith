// Part of FrontendSession: the module graph and source file reading.

import { compareLex, sortUniqueModuleKeys } from "../hir/ids.ts";
import { Sha256, sha256Bytes, sha256Utf8 } from "../hir/shared/hash.ts";
import { FLAG_WORKER_ENTRY, asNodeId, splitDefKey, type DefKey, type Sha256Hex, type ModuleKey } from "../hir/ids.ts";
import { TK_NEW } from "../hir/schema.ts";
import type { ReadableSeg } from "../hir/tree/segment.ts";
import type { FrontendDiag, HirMetadata, ReadonlyFileSystem } from "./base.ts";
import type { RequestGraph } from "./assemble/module-order.ts";
import type { StdBindTarget } from "./assemble/stdlib.ts";
import type { StdBindEnv } from "./passes/t5/t5-stdbind.ts";
import { TSS1089, computeLineStartsUtf8, resolveRawDiag, sortDiagnostics } from "./diag.ts";
import { parseManifest } from "./spec/package-manifest.ts";
import { mappedByConfig, packageResource, resolveAsset, assetUri } from "./spec/resources.ts";
import { isPathUnderDir, isPosixAbsolute, posixJoin, posixRelative, posixDirname, posixResolve, ModuleKeys, posixNormalize, type PackageOptions, type ProjectSpec } from "./spec/module-keys.ts";
import type { ProjectHandle, SnapshotId, TirClient } from "./checker/snapshot-client.ts";
import { encodeUtf8Bytes } from "./session-stats.ts";
import type { MacroFile, ModuleGraphResult, ResolvedModuleRecord, StaticAsset } from "./session-types.ts";

/**
 * Fingerprint of the program's ambient surface (a version item of the L1 ValidityKey): "ModuleKey + content hash" for each of ambientFiles.
 * Global declarations, `declare global` and augmentations from other modules change the TIR of modules that do not import them (std too),
 * and ValidityKey only has the module's source and direct dependencies' declHash. Without this, editing a global .d.ts would not
 * invalidate its users, and same-named modules of two projects would false-hit. ModuleKey is location independent.
 */
export function ambientSurfaceHash(graph: ModuleGraphResult, reader: SourceFileReader): Sha256Hex {
  const lines = graph.ambientFiles.map((f) => `${graph.keys.keyOf(f)}\0${reader.read(f)?.hash ?? "unreadable"}`).sort(compareLex);
  return sha256Utf8(lines.join("\n"));
}

/**
 * The text of a source file as the checker has it, in UTF-8: without a byte order mark, UTF-16 transcoded, and U+FFFD for what is no
 * character. Both sides then agree on the hash and on every position. A mark of UTF-16 is no UTF-8 and reads as U+FFFD, so only a text
 * that starts with one is read again as bytes.
 */
export function readSourceBytes(fs: ReadonlyFileSystem, filePath: string): Uint8Array | undefined {
  const text = fs.readFileUtf8(filePath);
  if (text === undefined) return undefined;
  const raw = text.startsWith("\ufffd") ? fs.readFileBytes(filePath) : undefined, little = raw?.[0] === 0xff && raw[1] === 0xfe;
  if (raw === undefined || !(little || (raw[0] === 0xfe && raw[1] === 0xff))) return encodeUtf8Bytes(text.startsWith("\ufeff") ? text.slice(1) : text);
  let decoded = "";
  for (let i = 2; i + 1 < raw.byteLength; i += 2) decoded += String.fromCharCode(little ? raw[i]! | (raw[i + 1]! << 8) : (raw[i]! << 8) | raw[i + 1]!);
  return encodeUtf8Bytes(decoded);
}

/** Contents of one source file in this round: one disk read, one hash and line table, shared by snapshot sync and module graph building */
export interface SourceSnapshot {
  readonly bytes: Uint8Array;
  readonly hash: Sha256Hex;
  readonly lineStarts: Uint32Array;
}

/**
 * Source file read cache of one compile (files do not change within a compile). Across compiles only the toolchain's immutable files
 * (std / lib / platform implementations, `retainOnly`) are kept: user files are re-read every round, so changes the watcher merged or missed, and new files, are never read from an old snapshot or "not found".
 */
export class SourceFileReader {
  private readonly fs: ReadonlyFileSystem;
  private readonly cache = new Map<string, SourceSnapshot | null>();
  private readonly revalidate = new Map<string, SourceSnapshot>();

  constructor(fs: ReadonlyFileSystem) {
    this.fs = fs;
  }

  read(filePath: string): SourceSnapshot | undefined {
    const hit = this.cache.get(filePath);
    if (hit !== undefined) return hit ?? undefined;
    const bytes = readSourceBytes(this.fs, filePath);
    const previous = this.revalidate.get(filePath);
    let snap: SourceSnapshot | null = null;
    if (bytes !== undefined) {
      const hash = sha256Bytes(bytes);
      snap = previous?.hash === hash ? previous : { bytes, hash, lineStarts: computeLineStartsUtf8(bytes) };
    }
    this.cache.set(filePath, snap);
    return snap ?? undefined;
  }

  /** Start a new compile: keep only the snapshots of files `stable` accepts; never a cached "does not exist". */
  retainOnly(stable: (filePath: string) => boolean): void {
    this.revalidate.clear();
    for (const [filePath, snap] of this.cache) {
      if (snap !== null && stable(filePath)) continue;
      if (snap !== null) this.revalidate.set(filePath, snap);
      this.cache.delete(filePath);
    }
  }
}

/**
 * What a build may pack: a file (by its real path) in the project, in the workspace around it, in the importing
 * dependency, or, for a bare specifier, in the package it names.
 */
function resourceAllowed(spec: ProjectSpec, keys: ModuleKeys, fs: ReadonlyFileSystem, from: string, specifier: string, file: string): boolean {
  const roots = [spec.projectRoot, spec.resourceRoot];
  const within = (): boolean => roots.some((root) => isPathUnderDir(root, file));
  if (within()) return true;
  // a package.json around the project (a home directory's) is not a dependency
  const importer = keys.packageDirOf(from);
  if (importer !== undefined && importer !== spec.projectRoot && !isPathUnderDir(importer, spec.projectRoot)) roots.push(importer);
  const named = /^[./]|(?:^|\/)\.\.(?:\/|$)/.test(specifier) ? undefined : keys.packageDirOf(file);
  if (named !== undefined) roots.push(named);
  for (let dir = spec.projectRoot; ; dir = posixDirname(dir)) {
    const manifest = fs.readFileUtf8(posixJoin(dir, "package.json"));
    if (fs.fileExists(posixJoin(dir, "pnpm-workspace.yaml")) || parseManifest(manifest)?.workspaces !== undefined) {
      roots.push(dir);
      break;
    }
    if (posixDirname(dir) === dir) break;
  }
  return within();
}

/**
 * Walks the module graph from `roots`: one lithModuleGraph call returns the whole import graph reachable from the roots in the program of the checker, then the edges are walked locally.
 * Files of role lib (std lib declarations and global declaration files) are not modules: not in the graph, not dependencies, not followed. Every import of a user file is first checked against the platform module table visibility
 * (TSS0005 / TSS1038); a failing edge stays out of the graph. Imports of JavaScript-only code report TSS1089. Specifiers the checker did not resolve stay out of the graph; lithEmitTir reports TS2307.
 */
export async function resolveModuleGraph(
  spec: ProjectSpec,
  roots: readonly string[],
  fs: ReadonlyFileSystem,
  reader: SourceFileReader,
  client: TirClient,
  snapshot: SnapshotId,
  project: ProjectHandle,
  opts?: PackageOptions,
): Promise<ModuleGraphResult> {
  const keys = new ModuleKeys(spec, fs, opts);
  const diags: FrontendDiag[] = [];
  const staleSources = new Map<string, Sha256Hex>(); // detour-ok: a result of this resolve, handed to the round that retries
  const realRoots = roots.map((r) => posixNormalize(fs.fileExists(r) ? fs.realpath(r) : r));
  const graph = await client.moduleGraph({ snapshot, project, roots: realRoots });
  if (graph.probes !== undefined && fs instanceof TrackingReadonlyFs) {
    for (const probe of graph.probes) if (keys.roleOf(probe.path) === "user") fs.watch(probe.path, probe.found);
  }
  const entries = new Map(graph.files.map((f) => [posixNormalize(f.file), f] as const));

  const macros = new Map(graph.macros.map((m) => [posixNormalize(m.file), m.exports] as const));
  const queued = new Set<string>();
  const queue: string[] = [];
  const enqueue = (file: string): void => {
    if (keys.roleOf(file) === "lib" || queued.has(file)) return;
    queued.add(file);
    queue.push(file);
  };
  for (const r of realRoots) enqueue(r);

  // An importer may come later in the graph. Even one file can both import and start
  // the same Worker, a distinction the dependency sets below would lose.
  const awaitEntries = new Map<string, boolean>();
  /** Files that are modules of the program: a program that is made of macros has some that its standard library imports as macros. */
  const ordinary = new Set<string>(spec.entryFiles.map((r) => posixNormalize(fs.fileExists(r) ? fs.realpath(r) : r)));
  for (const file of graph.files) {
    for (const imp of file.imports) {
      if (imp.target === "") continue;
      const target = posixNormalize(imp.target);
      if (imp.macro !== true) ordinary.add(target);
      awaitEntries.set(target, imp.kind === "worker" && awaitEntries.get(target) !== false);
    }
  }
  for (const root of spec.entryFiles) awaitEntries.set(posixNormalize(root), true);

  const records: ResolvedModuleRecord[] = [];
  const macroFiles: MacroFile[] = [];
  const fileOfKey = new Map<ModuleKey, string>(); // detour-ok: only to name both files of a clash
  for (let i = 0; i < queue.length; i++) {
    const filePath = queue[i]!;
    const entry = entries.get(filePath);
    const src = entry?.found === true ? reader.read(filePath) : undefined;
    if (entry !== undefined && src !== undefined && src.hash !== entry.sourceHash) staleSources.set(filePath, entry.sourceHash);
    if (entry === undefined || src === undefined) {
      diags.push(resolveRawDiag({ code: "TSS0001", message: `Cannot read source file '${filePath}'.`, file: filePath, utf8Pos: 0, utf8End: 0 }));
      continue;
    }
    const moduleKey = keys.keyOf(filePath);
    const other = fileOfKey.get(moduleKey);
    if (other !== undefined) {
      diags.push(resolveRawDiag({ code: "TSS0001", message: `'${other}' and '${filePath}' are both the module '${moduleKey}': the program has two packages of that name (two versions of one, or a package.json without "name" outside the project). Typelith cannot compile both yet; make the dependencies resolve to one copy.`, file: filePath, utf8Pos: 0, utf8End: 0 }));
    }
    fileOfKey.set(moduleKey, filePath);
    const macroExports = macros.get(filePath);
    const isModule = macroExports === undefined || ordinary.has(filePath);
    if (isModule && entry.withoutCode === true) {
      diags.push(resolveRawDiag({ code: "TSS0011", message: `'${filePath}' defines macros, and is imported as a module: import it with { type: "macro" }`, file: filePath, utf8Pos: 0, utf8End: 0 }));
      continue;
    }
    const role = isModule ? keys.roleOf(filePath) : "macro";
    if (macroExports !== undefined) macroFiles.push({ moduleKey, file: filePath, exports: macroExports });
    const allowTopLevelAwait = role === "user" && awaitEntries.get(filePath) === true;
    const staticDepSet = new Set<ModuleKey>();
    const reExportDepSet = new Set<ModuleKey>();
    const workerDepSet = new Set<ModuleKey>();
    const resolutions: string[] = [];
    const assets: StaticAsset[] = [];
    // What a macro imports runs in the compiler and is no part of the program.
    for (const imp of role === "macro" ? [] : entry.imports) {
      if (imp.target === "" && /\.(png|jpg|jpeg|webp|gif|svg|avif|ttf|otf|ttc|woff|woff2|db|sqlite|bin|txt|wasm|mp3|wav|mp4)$/.test(imp.specifier)) {
        const base = posixDirname(filePath);
        const inputs: string[] = [];
        const path = resolveAsset(imp.specifier, base, spec.projectRoot, spec.compilerOptions, file => {
          inputs.push(file);
          return fs.readFileUtf8(file);
        }, file => {
          inputs.push(file);
          return fs.fileExists(file);
        });
        if (imp.kind !== "import" || !path || !fs.fileExists(path)) {
          for (const file of path ? [...inputs, path] : inputs) if (!fs.fileExists(file)) fs.missing?.(file);
          // A default import whose file is known but absent cannot be read; anything else cannot be resolved.
          const known = path ?? (imp.specifier.startsWith(".") || imp.specifier.startsWith("/") ? posixResolve(base, imp.specifier) : undefined);
          const message = imp.kind === "import" && known !== undefined ? `Cannot read asset '${known}'.`
            : `Cannot resolve asset '${imp.specifier}' as a default import.`;
          diags.push(resolveRawDiag({ code: "TSS0001", message, file: filePath, utf8Pos: imp.pos, utf8End: imp.end }, src.lineStarts, src.bytes));
          continue;
        }
        const real = posixNormalize(fs.realpath(path));
        if (!resourceAllowed(spec, keys, fs, filePath, imp.specifier, real)) {
          diags.push(resolveRawDiag({ code: "TSS0001", message: `Asset '${imp.specifier}' is '${real}', outside the project, its workspace and the package it belongs to; a build does not pack files from elsewhere. Move it into the project, declare a workspace ("workspaces" in package.json, or pnpm-workspace.yaml) that contains both, or ship it in a package and import it by the package name.`, file: filePath, utf8Pos: imp.pos, utf8End: imp.end }, src.lineStarts, src.bytes));
          continue;
        }
        const logical = "@app/" + posixRelative(spec.resourceRoot, path);
        assets.push({ specifier: imp.specifier, path: real, logical, inputs, uri: assetUri(logical) });
        continue;
      }
      const target = imp.target === "" ? "" : posixNormalize(imp.target);
      if (target === "" && fs instanceof TrackingReadonlyFs) {
        if (imp.specifier.startsWith(".")) {
          fs.unresolvedImports = true;
          watchMissingImport(fs, posixResolve(posixDirname(filePath), imp.specifier));
        } else if (imp.noSource === undefined && /^(?:@[^:\/]+\/)?[^:#@\/][^:]*$/.test(imp.specifier) && !spec.platformModules.has(imp.specifier)) {
          fs.unresolvedImports = true;
          watchPackage(fs, filePath, imp.specifier, spec.compilerOptions["customConditions"]);
        }
      }
      const vis = keys.checkImport(filePath, imp.specifier, target, imp.pos, imp.end);
      if (vis !== undefined) {
        diags.push(resolveRawDiag(vis, src.lineStarts, src.bytes));
        continue;
      }
      const js = imp.noSource;
      if (js !== undefined && keys.roleOf(filePath) === "user" && keys.roleOf(posixNormalize(js)) === "user") {
        const message = `the values imported from '${imp.specifier}' need ${js}, ${js.endsWith("ts") ? "which only declares types for JavaScript code" : "which is JavaScript"}. Typelith compiles TypeScript and cannot run .js files; use a package that ships its .ts source${js.endsWith("ts") ? ", or `import type` if only its types are needed" : ""}.`;
        diags.push(resolveRawDiag({ code: TSS1089, message, file: filePath, utf8Pos: imp.pos, utf8End: imp.end }, src.lineStarts, src.bytes));
        continue;
      }
      if (target === "" || keys.roleOf(target) === "lib") continue;
      if (keys.roleOf(filePath) === "user" && !imp.specifier.startsWith(".") && !isPosixAbsolute(imp.specifier) && !spec.platformFiles.has(imp.specifier)) {
        fs.resolvedPackage?.(filePath, imp.specifier, target, mappedByConfig(imp.specifier, spec.compilerOptions));
      }
      const dep = keys.keyOf(target);
      resolutions.push(imp.specifier, dep, keys.packageType(target));
      staticDepSet.add(dep); // cache validity follows the target even though initialization does not
      if (imp.kind === "worker") workerDepSet.add(dep);
      if (imp.kind === "reexport") reExportDepSet.add(dep);
      enqueue(target);
    }
    records.push({
      moduleKey,
      assets,
      logicalPath: keys.logicalPath(filePath),
      filePath,
      role,
      allowTopLevelAwait,
      rawSourceHash: src.hash,
      // An edit to another file can change this module's subset diagnostics (TSS1013).
      // The TIR embeds asset URIs, so editing only the asset bytes leaves it valid.
      resolutionHash: sha256Utf8(src.hash + JSON.stringify([keys.packageType(filePath), allowTopLevelAwait, resolutions, assets.map(a => a.uri)])),
      origBytes: src.bytes,
      origLineStarts: src.lineStarts,
      staticDeps: sortUniqueModuleKeys(staticDepSet, moduleKey),
      reExportDeps: sortUniqueModuleKeys(reExportDepSet, moduleKey),
      workerDeps: sortUniqueModuleKeys(workerDepSet, moduleKey),
    });
  }

  records.sort((a, b) => compareLex(a.moduleKey, b.moduleKey));
  const byModuleKey = new Map<ModuleKey, ResolvedModuleRecord>();
  for (const rec of records) byModuleKey.set(rec.moduleKey, rec);
  const ambientFiles: string[] = []; // detour-ok: a list in the result, no lookup table
  for (const f of graph.ambientFiles) {
    const file = posixNormalize(f.file);
    ambientFiles.push(file);
    const src = reader.read(file);
    if (src !== undefined && src.hash !== f.sourceHash) staleSources.set(file, f.sourceHash);
  }
  ambientFiles.sort(compareLex);
  return { keys, macroFiles, modules: records, byModuleKey, diagnostics: sortDiagnostics(diags), ambientFiles, staleSources };
}

/**
 * HIR environment identity: part of the L2 key and the condition for reusing HIR segments within a session. It covers the macro implementation fingerprint (implementation and project context;
 * files macros read are not here but in each entry's macroInputs), the full std binding set (stdBindHash), platform constants and the program's ambient surface (`ambient`: declarations readable without import; facts like member optionality are read only by lowering and are not in TIR).
 * Program-dependent parts are not in the key; they are in each entry's envelope (HirMetadata: std modules it binds, its own lib class aliases,
 * the Worker entry table if it has a Worker call site) and `hirEnvelopeCurrent` checks each on lookup.
 */
export function hirEnvironmentHash(macroImplHash: Sha256Hex, stdBind: Sha256Hex | undefined, platformConsts: ReadonlyMap<string, boolean> | undefined, ambient: Sha256Hex): Sha256Hex {
  const sha = new Sha256();
  sha.updateFramedUtf8("lith:hir-env");
  sha.updateFramedUtf8(macroImplHash);
  sha.updateFramedUtf8(ambient);
  sha.updateFramedUtf8(stdBind ?? "");
  const rows = [...(platformConsts ?? [])].sort((a, b) => compareLex(a[0], b[0]));
  sha.updateU32LE(rows.length);
  for (const [key, value] of rows) {
    sha.updateFramedUtf8(key);
    sha.updateU32LE(value ? 1 : 0);
  }
  return sha.digestHex();
}

/**
 * The full std binding set: lib module set and the std annotation table StdIndex (lib / language item path → std implementation). Lowering looks bindings up in the whole StdIndex (including paths that are absent),
 * so any change of the table invalidates all modules that use stdBind. It changes only with std's privileged exports and the project's lib settings, not with the user modules, packages or Worker entries of the program.
 */
export function stdBindHash(stdBind: StdBindEnv): Sha256Hex {
  const sha = new Sha256();
  const libs = [...stdBind.libModules].sort(compareLex);
  sha.updateU32LE(libs.length);
  for (const mod of libs) sha.updateFramedUtf8(mod);
  const table = (map: ReadonlyMap<string, StdBindTarget>): void => {
    const keys = [...map.keys()].sort(compareLex);
    sha.updateU32LE(keys.length);
    for (const key of keys) {
      const t = map.get(key)!;
      sha.updateFramedUtf8(key);
      sha.updateFramedUtf8(t.def);
      sha.updateFramedUtf8(t.accessor === true ? "accessor" : t.kind);
    }
  };
  table(stdBind.index.lib);
  table(stdBind.index.lang);
  return sha.digestHex();
}

/** Whether the segment has a Worker call site (`new Worker(new URL(…))`, TK_NEW with FLAG_WORKER_ENTRY): if so the HIR uses the program's Worker entry numbers. */
export function hasWorkerSite(seg: ReadableSeg): boolean {
  const n = seg.nodeCount;
  for (let id = 1; id < n; id++) {
    const node = asNodeId(id);
    if (seg.kindOf(node) === TK_NEW && (seg.flagsOf(node) & FLAG_WORKER_ENTRY) !== 0) return true;
  }
  return false;
}

/** Facts of this round's program needed to check the envelope of a found L2 entry. */
export interface HirEnvelopeFacts {
  /** Effective declHash of each module this round (for std binding checks) */
  readonly declHashes: ReadonlyMap<ModuleKey, Sha256Hex>;
  /** lib class → std class alias table used by assembly */
  readonly libClassImpls: ReadonlyMap<DefKey, DefKey> | undefined;
  /** The program's Worker entry table (target module → entry number, ProgramIndex.workerEntryIds) */
  readonly workerEntryIds: ReadonlyMap<ModuleKey, number>;
  /** Which modules evaluate which: what a macro may import */
  readonly requests: RequestGraph;
}

/**
 * HIR envelope of a module: the program facts, beyond its dependencies, that lowering used, one by one.
 * - `stdDeps`: modules the HIR imports that `bound` accepts as binding targets (std modules; modules outside TIR dependencies when resuming offline) with their hashes;
 * - `libAliases`: this module's lib class aliases from its TIR type table (libClassAliasesOfSeg), mapped by this round's alias table;
 * - `workerEntries`: the whole Worker entry table when TIR has a Worker call site (t5 rewrites targets into entry numbers; a target not in the table makes t5 report
 *   TSS1088 and nothing is cached, so entries with call sites have a non-empty table); empty otherwise.
 */
export function hirEnvelopeOf(
  tirSeg: ReadableSeg,
  hirSeg: ReadableSeg,
  bound: (mod: ModuleKey) => boolean,
  hashes: ReadonlyMap<ModuleKey, Sha256Hex>,
  libAliases: readonly (readonly [DefKey, DefKey])[],
  workerEntryIds: ReadonlyMap<ModuleKey, number>,
  warnings: readonly FrontendDiag[],
): HirMetadata {
  const targets = new Set<ModuleKey>(); // detour-ok: dedup of the HIR import targets (was `bound` in session.ts)
  for (let j = 0; j < hirSeg.importCount; j++) {
    const target = hirSeg.getImport(j).moduleKey;
    if (target !== hirSeg.moduleKey && bound(target)) targets.add(target);
  }
  // a target without a hash records "", which no lookup matches: such an entry never hits
  const stdDeps: [ModuleKey, Sha256Hex][] = [];
  for (const target of Array.from(targets).sort(compareLex)) stdDeps.push([target, hashes.get(target) ?? ("" as Sha256Hex)]);
  const workerEntries: [ModuleKey, number][] = [];
  if (hasWorkerSite(tirSeg)) {
    for (const [mod, id] of workerEntryIds) workerEntries.push([mod, id]);
    workerEntries.sort((a, b) => compareLex(a[0], b[0]));
  }
  return { warnings, stdDeps, libAliases: libAliases.slice(), workerEntries };
}

/** Whether the entry's envelope still holds in this round's program: O(envelope size), independent of the module count. */
export function hirEnvelopeCurrent(meta: HirMetadata, facts: HirEnvelopeFacts): boolean {
  for (const [mod, hash] of meta.stdDeps) if (facts.declHashes.get(mod) !== hash) return false;
  for (const [lib, impl] of meta.libAliases) if (facts.libClassImpls?.get(lib) !== impl) return false;
  if (meta.workerEntries.length > 0) {
    if (meta.workerEntries.length !== facts.workerEntryIds.size) return false;
    for (const [mod, id] of meta.workerEntries) if (facts.workerEntryIds.get(mod) !== id) return false;
  }
  return true;
}


/** These were missing in the checker's snapshot even if installation finished before the watch was set up.
 * Only an unresolved import admits declaration substitutions. A JS sibling probe already has its declaration. */
function watchMissingImport(fs: TrackingReadonlyFs, file: string): void {
  fs.watch(file, false);
  const declaration = file.replace(/\.([cm]?)jsx?$/, ".d.$1ts");
  if (declaration !== file) fs.watch(declaration, false);
}

/** Watches for what would let the package import `specifier` of `from` resolve: its package.json in a `node_modules` above, then its entry. */
function watchPackage(fs: TrackingReadonlyFs, from: string, specifier: string, custom: unknown): void {
  // projectConfig already folded the target's platformConditions into customConditions.
  const conditions = ["types", "import"];
  const extra: readonly unknown[] = Array.isArray(custom) ? custom : [];
  for (const condition of extra) if (typeof condition === "string") conditions.push(condition);
  try {
    packageResource(specifier, posixDirname(from), file => fs.watch(file) === undefined ? fs.readFileUtf8(file) : undefined, file => {
      watchMissingImport(fs, file);
      return fs.fileExists(file);
    }, conditions);
  } catch { /* its package.json is still being written, and watched */ }
}

/** Track every real project input file that `FrontendSession` reads. */
export class TrackingReadonlyFs implements ReadonlyFileSystem {
  private readonly inner: ReadonlyFileSystem;
  private readonly ignoredPrefixes: readonly string[];
  unresolvedImports = false;
  readonly files = new Set<string>();
  readonly missingCandidateDirs = new Set<string>();
  /** The missing paths themselves: only a change on the way to one of them (the file, or a directory created above it)
   * is relevant in a missing candidate's directory, not every file there (an ancestor probe would watch `~/work`). */
  readonly missingCandidates = new Set<string>();

  missing(path: string): string | undefined {
    let dir = posixDirname(path);
    while (!this.inner.directoryExists(dir)) {
      const parent = posixDirname(dir);
      if (parent === dir) return;
      dir = parent;
    }
    // Events come from the real directory. Only the suffix below it may not exist yet.
    const real = posixNormalize(this.inner.realpath(dir));
    this.missingCandidates.add(posixResolve(real, posixRelative(dir, path)));
    this.missingCandidateDirs.add(real);
    return real;
  }

  constructor(inner: ReadonlyFileSystem, ignoredPrefixes: readonly string[]) {
    this.inner = inner;
    this.ignoredPrefixes = ignoredPrefixes.map((p) => posixNormalize(p));
  }

  resolvedPackage(from: string, specifier: string, target: string, mapped: boolean): void {
    this.inner.resolvedPackage?.(from, specifier, target, mapped);
  }

  /** Use the original probe result when the caller already has it. */
  watch(path: string, found = this.inner.fileExists(path)): string | undefined {
    if (!found) return this.missing(path);
    this.record(path);
    this.record(this.inner.realpath(path));
    return undefined;
  }

  readFileBytes(path: string): Uint8Array | undefined {
    return this.inner.readFileBytes(path);
  }

  private record(path: string): void {
    const norm = posixNormalize(path);
    for (const prefix of this.ignoredPrefixes) {
      if (prefix.length > 0 && (norm === prefix || norm.startsWith(`${prefix}/`))) return;
    }
    this.files.add(norm);
  }

  readFileUtf8(path: string): string | undefined {
    const text = this.inner.readFileUtf8(path);
    if (text !== undefined) {
      this.record(path); // the link too: it may come to name another file
      this.record(this.inner.realpath(path));
    }
    return text;
  }

  fileExists(path: string): boolean {
    return this.inner.fileExists(path);
  }

  directoryExists(path: string): boolean {
    return this.inner.directoryExists(path);
  }

  realpath(path: string): string {
    return this.inner.realpath(path);
  }
}
