// Linked command and macro programs depend on the entire compiler stack and archive.
import type { EntryForm } from "../../emit/runtime/m5-program-units.ts";
import { isPathUnderDir, posixDirname, posixNormalize, posixRelative, posixResolve } from "../../fe/spec/module-keys.ts";
import { parseManifest } from "../../fe/spec/package-manifest.ts";
import type { ReadonlyFileSystem } from "../../fe/base.ts";
import { sha256Bytes, sha256Utf8 } from "../../hir/shared/hash.ts";
import type { CliHost } from "../cli-host.ts";
import type { DriverHost } from "../host.ts";
import { nearestPackageDir, owningPackageDir } from "../project/lith-config.ts";
import { graphHash } from "../workers/macro-worker-program.ts";
import { allocAligned8, compareLex, type Sha256Hex } from "../../hir/ids.ts";
import { hashParts, type CacheVersions } from "./keys.ts";
import { encodeFrontendEntry, decodeFrontendEntry } from "./frontend-store.ts";
import { manifestDigest } from "./manifest.ts";
import { recordCursor, recordRows } from "./record-reader.ts";
import type { Tier0Store } from "./store.ts";

export function programKey(bucket: "macro" | "cmd", v: CacheVersions, archive: string,
  target: { triple: string; cpu: string; features: string }, sources: readonly string[], form: EntryForm = bucket === "macro" ? "library" : "binary"): Sha256Hex {
  return hashParts(bucket === "macro" ? "macro" : "cmd", [
    "lith_host_main", form, v.tir, v.hir, v.obj, archive, target.triple, target.cpu, target.features, ...sources,
  ]);
}

/** What a program was made of: a file by its text, a package.json by the fields that are read while compiling, and an import by the first `count`
 * packages with one of `names` on its way up from the directory `path`, the last being the one it took. That names no place above the importer, so
 * installers may copy or link packages as they like. */
type GraphRow = { readonly kind: "file" | "manifest"; readonly path: string }
  | { readonly kind: "import"; readonly path: string; readonly count: number; readonly names: readonly string[] };

export interface ProgramGraph {
  readonly rows: readonly GraphRow[];
  readonly hash: string;
}

function encodeRow(row: GraphRow): string[] {
  return [row.kind, row.path, ...row.kind === "import" ? [String(row.count), String(row.names.length), ...row.names] : []];
}

export function encodeGraph({ hash, rows }: ProgramGraph): string[] {
  return [hash, String(rows.length), ...rows.flatMap(encodeRow)];
}

export function decodeGraph({ string, uint, count, digest, invalid }: ReturnType<typeof recordCursor>): ProgramGraph {
  const hash = digest(true);
  const rows = recordRows(count(2), (): GraphRow => {
    const kind = string(), path = string();
    if (kind === "import") return { kind, path, count: uint(), names: recordRows(count(1), string) };
    return kind === "file" || kind === "manifest" ? { kind, path } : invalid();
  });
  if (!hash && rows.length !== 0) invalid();
  return { rows, hash };
}

/** A missing manifest, or an import with the packages it `met`. Manifests found go into `files`. */
interface PackageProbe {
  readonly row: GraphRow;
  readonly met?: readonly string[];
}

/** A source beside a directory comes before the directory. */
const BESIDE: ReadonlySet<string> = new Set([".ts", ".tsx", ".d.ts"]);

/** The packages with one of `names` in the directory `from` and above it, the nearest first, up to the one that is `last`. */
function packagesAbove(fs: ReadonlyFileSystem, from: string, names: readonly string[], last: (directory: string, count: number) => boolean): string[] {
  const met: string[] = [];
  for (let dir = from; ; dir = posixDirname(dir)) {
    if (!dir.endsWith("/node_modules")) for (const name of names) {
      const path = posixResolve(dir, `node_modules/${name}`);
      for (const ext of BESIDE) if (fs.fileExists(path + ext)) met.push(path + ext);
      if (!fs.directoryExists(path)) continue;
      met.push(posixNormalize(fs.realpath(path)));
      if (last(met.at(-1)!, met.length)) return met;
    }
    if (posixDirname(dir) === dir) return met;
  }
}

/** What a compile read: `files`, the digest of each path as it was asked for and of the file it is (undefined: two reads
 * differ, or nothing recorded what it held), and the probes for each package import (undefined if the resolution
 * could not be verified). Keep distinct targets: `foo` may be in @types when `foo/x` is not. */
export interface SourceReads {
  readonly files: Map<string, string | undefined>;
  readonly packages: Map<string, PackageProbe[] | undefined>;
  readonly absent?: Set<string> | undefined;
}

export function sourceReads(): SourceReads {
  return { files: new Map(), packages: new Map(), absent: new Set() };
}

export function appKey(root: string, file: string): string {
  return "@app/" + posixRelative(root, file);
}

export function appPath(root: string, key: string): string {
  return posixResolve(root, key.slice(5));
}

/** The package directory of `file`, as its path tells it; without one, its own directory. */
function packagePart(file: string): string {
  return /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(file)?.[0] ?? posixDirname(file);
}

/** `fs`, recording in `reads` what each file held when it was read, and which package each import found. */
export function digestReads(fs: ReadonlyFileSystem, reads: SourceReads): ReadonlyFileSystem {
  const note = (file: string, digest: string): void => {
    reads.files.set(file, reads.files.has(file) && reads.files.get(file) !== digest ? undefined : digest);
  };
  const tracked: ReadonlyFileSystem = {
    readFileBytes: path => {
      // Binary assets and non-UTF8 sources read raw bytes directly; record their byte SHA-256.
      const bytes = fs.readFileBytes?.(path);
      if (bytes !== undefined) {
        const asked = posixNormalize(path);
        const file = posixNormalize(fs.realpath(path));
        const digest = sha256Bytes(bytes);
        note(file, digest);
        if (asked !== file) note(asked, digest);
      }
      return bytes;
    },
    readFileUtf8: path => {
      const text = fs.readFileUtf8(path);
      if (text === undefined) return undefined;
      const asked = posixNormalize(path);
      const file = posixNormalize(fs.realpath(path));
      // Not UTF-8: the text is not what the file holds
      const raw = text.includes("\ufffd") ? fs.readFileBytes?.(path) : undefined;
      const digest = raw === undefined ? sha256Utf8(text) : sha256Bytes(raw);
      note(file, digest);
      if (asked !== file) note(asked, digest);
      return text;
    },
    fileExists: path => fs.fileExists(path),
    directoryExists: path => fs.directoryExists(path),
    realpath: path => fs.realpath(path),
    resolvedPackage: (from, specifier, target, mapped) => {
      const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
      const dir = posixDirname(from);
      const key = `${dir}\0${name}\0${mapped ? "mapped" : ""}\0${packagePart(target)}`;
      if (reads.packages.has(key)) return;
      reads.packages.set(key, packagePaths(tracked, dir, name, target, mapped));
    },
  };
  return tracked;
}

type SourceHost = DriverHost & { readonly frontendFs: ReadonlyFileSystem };

/** The sources that come before the ones found: x.ts before x.tsx, x.d.ts and x/index.ts. */
function earlierSources(host: SourceHost, files: readonly string[]): string[] {
  const earlier: string[] = [];
  for (const file of files) {
    const source = /^(.*?)(\/index\.ts|\.tsx|\.d\.ts)$/.exec(file);
    if (source) for (const ext of source[2] === ".tsx" ? [".ts"] : [".ts", ".tsx"]) {
      if (!host.exists(source[1]! + ext)) earlier.push(source[1]! + ext);
    }
  }
  return earlier;
}

const missing = (path: string): PackageProbe => ({ row: { kind: "file", path } });

/** Record the search when the front end reports the import. A nearer package may already exist by codegen's end. */
function packagePaths(fs: ReadonlyFileSystem, from: string, name: string, file: string, mapped: boolean): PackageProbe[] | undefined {
  const target = posixNormalize(fs.realpath(file));
  const names = [name];
  if (target.includes("/@types/")) names.push("@types/" + name.replace("@", "").replace("/", "__"));
  if (!name.startsWith("#")) {
    const met = packagesAbove(fs, from, names, directory => isPathUnderDir(directory, target));
    if (met.some(directory => isPathUnderDir(directory, target))) {
      // Why a nearer one was not taken stands in its manifest
      const bare = met.map(directory => directory + "/package.json").filter(manifest => fs.readFileUtf8(manifest) === undefined);
      return [{ row: { kind: "import", path: from, count: met.length, names }, met }, ...bare.map(missing)];
    }
  }
  // A checkout may link just the sources. Prove self-import on disk, but track the manifest selected
  // from the importing path (including nearer misses). stateOf records both its contents and link target.
  const manifests: string[] = [];
  const lexical = nearestPackageDir(fs, from, manifests);
  const physical = posixNormalize(fs.realpath(from));
  const owner = owningPackageDir(fs, target);
  if (owner === undefined || owner !== (physical === from ? lexical : nearestPackageDir(fs, physical))) {
    if (!mapped) return undefined;
    if (!name.startsWith("#") || lexical === undefined) return [];
  }
  if (lexical === undefined || fs.readFileUtf8(manifests.pop()!) === undefined) return undefined;
  return manifests.map(missing);
}

/** Directories whose files a program's graph leaves out: the build's generated project, and @typelith/tsconfig, which
 * `CacheVersions` hashed before the build (only the checker reads it, so the front end has no digest of it). */
export function keyedDirs(host: { frontendFs: ReadonlyFileSystem; baseTsconfig: string }, generated: string): string[] {
  const dirs = [generated, posixDirname(host.baseTsconfig)];
  return [...dirs, ...dirs.map(dir => host.frontendFs.realpath(dir))];
}

/** Relocate the sources of a linked program before checking a hit. The generated
 * entry is private to a single build, and the archive is already in programKey. */
export function programSources(host: SourceHost, root: string, roots: ReadonlyMap<string, string>) {
  const normRoot = posixNormalize(root);
  const normRoots = [...roots].map(([name, dir]) => [name, posixNormalize(dir)] as const);
  /** What follows a root: nothing, a path in it, or a source beside it. */
  const ofRoot = (rest: string): boolean => rest === "" || rest.startsWith("/") || BESIDE.has(rest);
  const logical = (file: string): string => {
    const norm = posixNormalize(file);
    for (const [name, dir] of normRoots) {
      if (norm.startsWith(dir) && ofRoot(norm.slice(dir.length))) return name + norm.slice(dir.length);
    }
    return appKey(normRoot, norm);
  };
  const logicalRow = (row: GraphRow): GraphRow => ({ ...row, path: logical(row.path) });
  const nameOf = (row: GraphRow): string => encodeRow(logicalRow(row)).join("\0");
  const physical = (path: string): string => {
    if (path.startsWith("@app/")) return appPath(normRoot, path);
    for (const [name, dir] of normRoots) if (path.startsWith(name)) {
      const rest = path.slice(name.length);
      if (ofRoot(rest)) return posixNormalize(dir + rest);
    }
    return "";
  };
  const real = (path: string): string => posixNormalize(host.frontendFs.realpath(path));
  /** Most sources are std's, whose one root was resolved above: their names and texts tell all, and links need no look. */
  const isStd = (path: string): boolean => logical(path).startsWith("@std/");
  /** What a path is: the file or directory it leads to (another one is another program, whatever it holds) and the text. */
  const stateOf = (path: string, digest: string | undefined, resolved?: string): string => `${isStd(path) ? "" : logical(resolved ?? real(path))}\0${digest ?? ""}`;
  const stateOfMet = (met: readonly string[]): string => met.map(logical).join("\0");
  const stateNow = (row: GraphRow): string => {
    const { path } = row;
    if (row.kind === "import") return stateOfMet(packagesAbove(host.frontendFs, path, row.names, (_, met) => met === row.count));
    if (row.kind === "manifest") {
      const text = host.frontendFs.readFileUtf8(path);
      return text === undefined ? "absent" : stateOf(path, manifestDigest(text));
    }
    if (!isStd(path) && host.frontendFs.directoryExists(path)) return stateOf(path, undefined);
    const bytes = host.readFileIfExists(path);
    return bytes === undefined ? "absent" : stateOf(path, sha256Bytes(bytes));
  };
  return {
    logical,
    /** Where the files of a graph are here. */
    files: (graph: ProgramGraph): string[] => graph.rows.map(({ path }) => physical(path)).filter(file => file !== ""),
    /** The graph of what the front end read. Undefined, so nothing may be cached, when it cannot be told: a file without a
     * digest, a link that no longer leads to what was compiled. `keyed`: directories that need no digest, the generated
     * project and what the program's key already covers. `modules`: the files that are compiled. A package.json that is none of them counts
     * only as far as it decides how others are compiled; without `modules`, whole. */
    capture(reads: SourceReads, keyed: readonly string[], modules?: Iterable<string>): ProgramGraph | undefined {
      const skip = keyed.map(posixNormalize);
      const files = [...reads.files.keys()].filter(f => !skip.some(dir => isPathUnderDir(dir, posixNormalize(f))));
      // The checker takes two copies of a package for one if their versions agree: of a name with several, all counts
      const manifests = new Map<string, { digest: string; name: string }>(), copies = new Map<string, Set<string>>(), compiled = new Set([...modules ?? []].map(real));
      if (modules !== undefined) for (const file of files) if (file.endsWith("/package.json") && !compiled.has(real(file))) {
        const text = host.frontendFs.readFileUtf8(file);
        if (text === undefined || sha256Utf8(text) !== reads.files.get(file)) continue;
        const name = String(parseManifest(text)?.name);
        manifests.set(file, { digest: manifestDigest(text), name });
        copies.set(name, (copies.get(name) ?? new Set()).add(real(file)));
      }
      const states = new Map<string, { row: GraphRow; state: string }>();
      const put = (row: GraphRow, state: string): void => { states.set(nameOf(row), { row, state }); };
      for (const file of files) {
        const digest = reads.files.get(file);
        if (digest === undefined || (!isStd(file) && reads.files.get(real(file)) !== digest)) return undefined;
        const manifest = manifests.get(file);
        if (manifest !== undefined && copies.get(manifest.name)!.size === 1) put({ kind: "manifest", path: file }, stateOf(file, manifest.digest));
        else put({ kind: "file", path: file }, stateOf(file, digest));
      }
      for (const paths of reads.packages.values()) {
        if (paths === undefined) return undefined;
        for (const { row, met } of paths) {
          const expected = met === undefined ? "absent" : stateOfMet(met);
          if ((states.get(nameOf(row))?.state ?? stateNow(row)) !== expected) return undefined;
          put(row, expected);
        }
      }
      if (reads.absent !== undefined) {
        for (const path of reads.absent) {
          const row: GraphRow = { kind: "file", path: posixNormalize(path) };
          if (skip.some(dir => isPathUnderDir(dir, row.path)) || states.has(nameOf(row))) continue;
          if (stateNow(row) !== "absent") return undefined;
          put(row, "absent");
        }
      }
      for (const path of earlierSources(host, files.filter(f => !isStd(f)))) {
        const row: GraphRow = { kind: "file", path };
        if (!states.has(nameOf(row))) put(row, stateNow(row));
      }
      const all = [...states].sort(([a], [b]) => compareLex(a, b)).map(([, entry]) => entry);
      return { rows: all.map(({ row }) => logicalRow(row)), hash: graphHash(all, ({ state }) => state, ({ row }) => nameOf(row)) };
    },
    matches(graph: ProgramGraph): boolean {
      const rows = graph.rows.map((row): GraphRow => ({ ...row, path: physical(row.path) }));
      return rows.every(({ path }) => path !== "") && graphHash(rows, stateNow, nameOf) === graph.hash;
    },
  };
}

export interface MacroProgram {
  readonly hasFinalizers: boolean;
  /** SHA-256 of the program's library, which is also the name of its file ([`macroLibraryPath`]). */
  readonly library: Sha256Hex;
  readonly graph: ProgramGraph;
}

/** What a macro program gives, for the keys of the modules it expands: the program's key (compiler, libLLVM, runtime archive), the machine
 * code itself and the packages' whole `trees`, since a macro may read any file of its package when it runs. */
export function macroProgramHash(key: Sha256Hex, library: Sha256Hex, trees: readonly string[]): Sha256Hex {
  return hashParts("lith:macro-program", [key, library, ...trees]);
}

/** Where linked programs are kept: beside the entries of their bucket, each named by the digest of its bytes. */
export type LinkedBucket = "macro" | "cmd";

function linkedPath(host: Pick<DriverHost, "join" | "platform">, place: string, bucket: LinkedBucket, digest: string): string {
  return host.join(place, bucket, digest + (bucket === "macro" ? ".so" : host.platform === "win32" ? ".exe" : ""));
}

/**
 * The file of a cached program that may be run or loaded: it is code, so its directory has to be ours and closed to others, or the
 * toolchain's, and the file still has to be what was linked.
 */
export function findLinked(host: CliHost, store: Tier0Store, bucket: LinkedBucket, digest: string): string | undefined {
  const [cur, old] = store.places;
  for (const place of store.places) {
    const file = linkedPath(host, place, bucket, digest);
    try {
      if (!host.exists(file) || host.fileSha256(file) !== digest) continue;
    } catch { continue; /* the generation rotated */ }
    if (place === old) try { // the entry was promoted when it was read
      host.mkdirp(host.join(cur!, bucket));
      host.cacheFs.link(file, linkedPath(host, cur!, bucket, digest));
    } catch { /* another process did, or the cache cannot be written */ }
    return file;
  }
  return undefined;
}

export function installExecutable(host: CliHost, path: string, bytes: Uint8Array): void {
  host.writeFileAtomic(path, bytes);
  if (host.platform === "win32") return;
  const mode = host.run("chmod", ["700", path]);
  if (mode.status !== 0) throw new Error(mode.stderr);
}

/** Whether the program is in the cache now. A cache that cannot be written costs only the copy. */
export function saveLinked(host: CliHost, store: Tier0Store, bucket: LinkedBucket, generation: string, digest: string, bytes: Uint8Array): boolean {
  const dir = host.join(store.root, generation, bucket);
  const file = linkedPath(host, host.join(store.root, generation), bucket, digest);
  try {
    host.mkdirp(dir);
    if (host.exists(file) && host.fileSha256(file) === digest) return true;
    if (bucket === "macro") host.writeFileAtomic(file, bytes, true, 0o600);
    else {
      // Executable before it has its name: nobody finds it half made
      const tmp = host.cacheFs.temp(file);
      try {
        installExecutable(host, tmp, bytes);
        host.cacheFs.rename(tmp, file);
      } finally { host.removeDir(tmp); }
    }
    if (generation === "cur") store.account(bytes.byteLength);
    return true;
  } catch (e) {
    // A rollover can remove the directory during publication
    if (store.verify && host.exists(dir) && !host.exists(file)) throw e;
    return false;
  }
}

/** An entry holds the last programs that were made under its key: two worktrees, or versions of a package, can have the same macro file. */
const PROGRAMS = 4;

function decodePrograms(bytes: Uint8Array): MacroProgram[] {
  const { strings, seg } = decodeFrontendEntry(bytes);
  const cursor = recordCursor(strings), { count, digest, boolean, finish, invalid } = cursor;
  if (seg.byteLength !== 0) invalid();
  const programs = recordRows(count(4), (): MacroProgram => {
    const hasFinalizers = boolean(true), graph = decodeGraph(cursor);
    return { hasFinalizers, library: digest(), graph };
  });
  finish();
  return programs;
}

/** After this a build goes on by itself: whoever holds the turn may hang. */
const TURN_LIMIT_MS = 600_000;

/**
 * Waits until no other build makes the program `key`, and gives what ends this build's own turn. Compiling it takes a gigabyte, and builds that
 * start together (tests of a folder, a monorepo) would each do it. The lock is the system's and goes with its process. Without a lock, in a cache
 * that cannot be written, the build only does the work again.
 */
export async function programTurn(host: CliHost, store: Tier0Store, key: Sha256Hex): Promise<() => void> {
  const none = (): void => {}, dir = host.join(store.root, "locks"), file = host.join(dir, key);
  const locks = store.verify ? undefined : host.watchSupport;
  if (locks === undefined) return none;
  try {
    host.mkdirp(dir);
    const probe = host.cacheFs.temp(file);
    host.writeFile(probe, "");
    host.cacheFs.remove(probe);
  } catch { return none; }
  const library = locks.library();
  let quiet = true;
  for (const since = host.now(), limit = since + TURN_LIMIT_MS; host.exists(library) && host.now() < limit;) {
    try { return locks.acquireDevSession(library, file); } catch { /* another build has it */ }
    if (quiet && host.now() - since > 2000) {
      quiet = false;
      host.stderr("lith: waiting for another build that compiles the same macros\n");
    }
    await new Promise<void>(resolve => { setTimeout(resolve, 100); });
  }
  return none;
}

/** The program under `key` that was made from the sources there are now. */
export function loadProgram(store: Tier0Store, key: Sha256Hex, matches: (graph: ProgramGraph) => boolean): MacroProgram | undefined {
  if (store.verify) return undefined;
  return store.getWith("macro", key, bytes => {
    const program = decodePrograms(bytes).find(({ graph }) => matches(graph));
    if (program === undefined) throw new Error("made from other sources");
    return program;
  });
}

/** Whether the entry `bytes` was made from the sources there are now; one that does not decode was not. */
export function madeFrom(matches: (graph: ProgramGraph) => boolean, graphOf: (bytes: Uint8Array) => ProgramGraph): (bytes: Uint8Array) => boolean {
  return bytes => {
    let graph: ProgramGraph;
    try { graph = graphOf(bytes); } catch { return false; }
    return matches(graph);
  };
}

export function saveProgram(store: Tier0Store, key: Sha256Hex, entry: MacroProgram): void {
  const old = store.getWith("macro", key, decodePrograms) ?? [], known = old.some(({ graph }) => graph.hash === entry.graph.hash);
  const programs = known ? old.map(program => program.graph.hash === entry.graph.hash ? entry : program) : [entry, ...old.slice(0, PROGRAMS - 1)];
  const bytes = encodeFrontendEntry([String(programs.length), ...programs.flatMap(({ hasFinalizers, library, graph }) =>
    [hasFinalizers ? "1" : "0", ...encodeGraph(graph), library])], allocAligned8(0));
  if (store.verify) store.check("macro", key, bytes, () => "macro program", () => known);
  else store.write("macro", key, bytes);
}
