// @typelith/compiler/driver Single unified `package.json` `"lith"` parser.
// Parses and validates every field of `"lith"`:
//   - `lib`: path of the archive that takes the place of the toolchain's runtime, resolved relative to the owning `package.json` directory (CLI `--lib` overrides);
//   - `locales`: non-empty list of BCP 47 language tags (consumed by `driver/project/intl-data.ts`);
//   - `macros`: options of the project for the macros of a package, by the name of the package;
//   - `editorTypes`: whether `lith` keeps .lith/types.d.ts for the editor (editor-types.ts);
//   - `db`: the `lith db gen` generator config of @typelith/db (a list; the generator validates the entries, the driver only checks the shape);
//   - `commands`: `lith <command>` modules a dependency provides (command name -> TypeScript module path inside the package;
//     found by `findPluginCommand`, run by driver/project/plugin-command.ts on every host).
//   - `android`: what each exported entry needs in AndroidManifest.xml.
// Zero duplicate `package.json` `"lith"` parsing anywhere else in the driver.

import { compareVersions, neededToolchain } from "../../util/version.ts";
import { type ModuleKey } from "../../hir/ids.ts";
import type { ReadonlyFileSystem } from "../../fe/base.ts";
import { isPathUnderDir, posixDirname, posixJoin, posixRelative, posixResolve } from "../../fe/spec/module-keys.ts";
import { localDependency } from "../../fe/spec/resources.ts";
import { ANDROID_FIELDS } from "../../fe/spec/package-manifest.ts";
import { androidComponents, androidPermission, androidQuery } from "./android.ts";

const BCP47_TAG = /^[A-Za-z0-9-]+$/;

export interface LithConfig {
  readonly android?: ReadonlyMap<string, AndroidEntry>;
  readonly toolchain?: string;
  readonly lib?: string | undefined;
  readonly locales?: readonly string[] | undefined;
  readonly editorTypes?: boolean | undefined;
  readonly macros?: Readonly<Record<string, unknown>> | undefined;
  readonly db?: readonly unknown[] | undefined;
  readonly commands?: Readonly<Record<string, string>> | undefined;
}

export interface ProjectLithConfig {
  readonly dir: string;
  readonly file: string;
  readonly name: string;
  readonly config: LithConfig | undefined;
}

/** A file that the program imports `with { type: "macro" }`. */
export interface MacroPackage {
  /** The key of its module. */
  readonly name: ModuleKey;
  /** The directory of its package, or its own. */
  readonly dir: string;
  readonly entry: string;
  readonly exports: readonly string[];
  readonly options: unknown;
}

export function macroFilePackage(fs: ReadonlyFileSystem, file: string, name: ModuleKey, exports: readonly string[], options: MacroOptions): MacroPackage {
  const owner = owningPackageDir(fs, file), pkg = owner === undefined ? undefined : readPackage(fs, owner)?.name;
  return { name, dir: owner ?? posixDirname(file), entry: file, exports, options: pkg === undefined ? undefined : options[pkg] };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonEmptyString(file: string, field: string, v: unknown): string {
  if (typeof v !== "string" || v.trim().length === 0) {
    throw new Error(`${file}: ${field} must be a non-empty string`);
  }
  return v;
}

function stringList(file: string, field: string, v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x.length > 0)) {
    throw new Error(`${file}: ${field} must be a list of non-empty strings`);
  }
  return [...new Set(v as string[])];
}

export function archivePath(value: string, field: string): string {
  if (!/\.(?:a|lib)$/.test(value)) throw new Error(`${field} must be an explicit .a or .lib archive path, got ${JSON.stringify(value)}`);
  return value;
}

/** The keys of `"lith"` this compiler reads; any other key is an error (a typo is not silently ignored). */
const LITH_KEYS: ReadonlySet<string> = new Set(["ffi", "lib", "editorTypes", "toolchain", "locales", "macros", "db", "commands", "sourceLocale", "i18n", "android"]);
const I18N_KEYS: ReadonlySet<string> = new Set(["catalogs", "missing"]);

function rejectUnknownKeys(file: string, field: string, obj: Record<string, unknown>, known: ReadonlySet<string>): void {
  const unknown = Object.keys(obj).filter((k) => !known.has(k)).sort();
  if (unknown.length > 0) {
    throw new Error(`${file}: ${field} has unknown key${unknown.length > 1 ? "s" : ""} ${unknown.map((k) => `"${k}"`).join(", ")} (known: ${[...known].join(", ")})`);
  }
}

export type AndroidEntry = Partial<Record<(typeof ANDROID_FIELDS)[number], readonly string[]>>;

function androidEntries(file: string, exports: unknown, raw: unknown): Map<string, AndroidEntry> {
  if (!isRecord(raw)) throw new Error(file + ": lith.android must map entries to Android requirements");
  // A string, an array and a condition map are all ways to export just ".".
  const entries = isRecord(exports) && Object.keys(exports).some(k => k.startsWith(".")) ? exports : undefined;
  const out = new Map<string, AndroidEntry>();
  for (const [entry, row] of Object.entries(raw)) {
    const field = 'lith.android["' + entry + '"]';
    if (entries ? !Object.hasOwn(entries, entry) || entries[entry] === null : entry !== "." || exports === null) {
      throw new Error(file + ": " + field + " has no such entry in exports");
    }
    if (!isRecord(row)) throw new Error(file + ": " + field + " must be an object");
    rejectUnknownKeys(file, field, row, new Set<string>(ANDROID_FIELDS));
    const needs: AndroidEntry = {};
    for (const key of ANDROID_FIELDS) {
      const values = stringList(file, field + "." + key, row[key]);
      if (values === undefined) continue;
      try {
        if (key === "components") androidComponents(values);
        else for (const value of values) {
          if (key === "permissions") androidPermission(value);
          else androidQuery(value);
        }
      } catch (e) {
        throw new Error(file + ": " + field + "." + key + ": " + (e instanceof Error ? e.message : String(e)));
      }
      needs[key] = values;
    }
    out.set(entry, needs);
  }
  return out;
}

/** `"lith.sourceLocale"` and `"lith.i18n"`: the i18n macro and its Web build read them from package.json. */
function checkMessageConfig(file: string, raw: Record<string, unknown>, locales: readonly string[] | undefined): void {
  const source = raw["sourceLocale"];
  if (source !== undefined && (typeof source !== "string" || !BCP47_TAG.test(source) || locales?.includes(source) === false)) {
    throw new Error(`${file}: "lith.sourceLocale" must be a BCP 47 language tag, one of "lith.locales" if they are listed`);
  }
  const i18n = raw["i18n"];
  if (i18n === undefined) return;
  if (!isRecord(i18n)) throw new Error(`${file}: "lith.i18n" must be an object`);
  rejectUnknownKeys(file, '"lith.i18n"', i18n, I18N_KEYS);
  const catalogs = i18n["catalogs"];
  if (catalogs !== undefined && (typeof catalogs !== "string" || !catalogs.includes("{locale}"))) {
    throw new Error(`${file}: "lith.i18n.catalogs" must be a path pattern containing {locale}`);
  }
  const missing = i18n["missing"];
  if (missing !== undefined && missing !== "error" && missing !== "warn" && missing !== "source") {
    throw new Error(`${file}: "lith.i18n.missing" must be "error", "warn" or "source"`);
  }
}

/**
 * Parse and validate the `"lith"` section of one `package.json`. The
 * keys are checked for the project being built (`strictTop`), not for installed dependencies, whose
 * `package.json` may carry other tools' keys in the same section.
 */
export function parseLithConfig(file: string, json: unknown, strictTop = true): LithConfig | undefined {
  if (!isRecord(json)) throw new Error(`${file}: package.json must be a JSON object`);
  const raw = json["lith"];
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new Error(`${file}: "lith" must be a JSON object`);
  if (raw["macro"] !== undefined) throw new Error(`${file}: "lith.macro" is not supported: a macro is an export of a file that is imported with { type: "macro" }`);
  if (strictTop) rejectUnknownKeys(file, '"lith"', raw, LITH_KEYS);

  let lib: string | undefined;
  if (raw["lib"] !== undefined) lib = archivePath(nonEmptyString(file, '"lith.lib"', raw["lib"]), `${file}: "lith.lib"`);

  const editorTypes = raw["editorTypes"];
  if (editorTypes !== undefined && typeof editorTypes !== "boolean") throw new Error(`${file}: "lith.editorTypes" must be a boolean`);

  let locales: string[] | undefined;
  if (raw["locales"] !== undefined) {
    const list = raw["locales"];
    if (!Array.isArray(list) || list.length === 0 || !list.every((l) => typeof l === "string" && BCP47_TAG.test(l))) {
      throw new Error(`${file}: "lith": { "locales" } must be a non-empty list of BCP 47 language tags`);
    }
    locales = [...new Set(list as string[])];
  }
  if (strictTop) checkMessageConfig(file, raw, locales);

  let macros: Record<string, unknown> | undefined;
  if (raw["macros"] !== undefined) {
    const ms = raw["macros"];
    if (!isRecord(ms)) {
      throw new Error(`${file}: "lith.macros" must be an object mapping package names to options for their macros`);
    }
    macros = ms;
  }

  let db: unknown[] | undefined;
  if (raw["db"] !== undefined) {
    if (!Array.isArray(raw["db"])) throw new Error(`${file}: "lith.db" must be a list of database configurations`);
    db = raw["db"];
  }

  let commands: Record<string, string> | undefined;
  if (raw["commands"] !== undefined) {
    const c = raw["commands"];
    if (!isRecord(c) || !Object.values(c).every((v) => typeof v === "string" && v.length > 0)) {
      throw new Error(`${file}: "lith.commands" must map command names to module paths`);
    }
    commands = c as Record<string, string>;
  }

  const toolchain = raw["toolchain"];
  const config: LithConfig = { lib, editorTypes, locales, macros, db, commands,
    ...(raw.android === undefined ? {} : { android: androidEntries(file, json.exports, raw.android) }) };
  return toolchain === undefined ? config : { ...config, toolchain: nonEmptyString(file, "lith.toolchain", toolchain) };
}

interface ParsedPackage {
  readonly dir: string;
  readonly file: string;
  readonly name: string;
  readonly json: Record<string, unknown>;
  readonly lith: LithConfig | undefined;
}

export function readPackage(fs: ReadonlyFileSystem, dir: string, project = false): ParsedPackage | undefined {
  const file = posixJoin(dir, "package.json");
  const text = fs.readFileUtf8(file);
  if (text === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`${file}: not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  const lith = parseLithConfig(file, json, project);
  const obj = json as Record<string, unknown>;
  const name = typeof obj["name"] === "string" && obj["name"].length > 0 ? obj["name"] : "app";
  return { dir: fs.realpath(dir), file, name, json: obj, lith };
}

/** The package directory that owns `file` (nearest `package.json` up the tree). */
export function owningPackageDir(fs: ReadonlyFileSystem, file: string): string | undefined {
  return nearestPackageDir(fs, posixDirname(fs.fileExists(file) ? fs.realpath(file) : file));
}

/** The directory macros name project files from (`@app/`), and so the one asset URIs are relative to: the package of `file`,
 * the entry or tsconfig of the build, or its own directory without one. */
export function projectDirOf(fs: ReadonlyFileSystem, file: string): string {
  return owningPackageDir(fs, file) ?? posixDirname(fs.realpath(file));
}

/** The `package.json` files that would take `file` out of the project `root` if they existed. */
export function nearerManifests(fs: ReadonlyFileSystem, file: string, root: string): string[] {
  const found: string[] = [];
  for (let dir = posixDirname(fs.realpath(file)); dir !== root && isPathUnderDir(root, dir); dir = posixDirname(dir)) found.push(posixJoin(dir, "package.json"));
  return found;
}

/** `dir` or its nearest ancestor with a `package.json`. */
export function nearestPackageDir(fs: ReadonlyFileSystem, dir: string, probes?: string[]): string | undefined {
  for (; ; dir = posixDirname(dir)) {
    const file = posixJoin(dir, "package.json");
    probes?.push(file);
    if (fs.fileExists(file)) return dir;
    if (posixDirname(dir) === dir) return undefined;
  }
}

/** Read and parse the nearest owning `package.json`'s `"lith"` config for `file`. */
export function readProjectLithConfig(fs: ReadonlyFileSystem, file: string): ProjectLithConfig | undefined {
  const dir = owningPackageDir(fs, file);
  if (dir === undefined) return undefined;
  const pkg = readPackage(fs, dir, true);
  if (pkg === undefined) return undefined;
  return { dir: pkg.dir, file: pkg.file, name: pkg.name, config: pkg.lith };
}

/**
 * Resolve `package.json`'s `"lith": { "lib": … }` relative to the owning `package.json` directory.
 * Throws if a configured path does not exist.
 */
export function resolveProjectLib(fs: ReadonlyFileSystem, file: string, triple: string): string | undefined {
  const project = readProjectLithConfig(fs, file);
  const lib = project?.config?.lib;
  return lib === undefined ? undefined : resolvePackageLib(fs, project!, lib, triple);
}

function resolvePackageLib(fs: ReadonlyFileSystem, project: { dir: string; file: string }, lib: string, triple: string): string {
  const path = lib.replace(/\$\{[^}]*\}/g, token => {
    if (token === "${triple}") return triple;
    throw new Error(`${project.file}: "lith.lib" unknown placeholder ${token}`);
  });
  const resolved = posixResolve(project.dir, path);
  if (!fs.fileExists(resolved)) {
    throw new Error(`${project.file}: "lith.lib" ${lib} resolved to ${resolved}, which does not exist`);
  }
  return fs.realpath(resolved);
}

/** Resolve an installed dependency directory: `file:` / `link:` spec, else nearest `node_modules/<name>`. */
function resolveDependency(fs: ReadonlyFileSystem, from: string, name: string, spec: unknown): string | undefined {
  const dir = localDependency(from, spec);
  if (dir !== undefined) {
    // A file: tarball is an install input. Its package owns declarations
    // under node_modules, even when the original archive has gone away.
    if (fs.fileExists(posixJoin(dir, "package.json"))) return dir;
    if (String(spec).startsWith("link:")) return undefined;
  }
  for (let dir = from; ; dir = posixDirname(dir)) {
    const candidate = posixJoin(dir, "node_modules", name);
    if (fs.fileExists(posixJoin(candidate, "package.json"))) return candidate;
    if (posixDirname(dir) === dir) return undefined;
  }
}

function dependencyEntries(pkg: ParsedPackage, withDev: boolean): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const field of withDev ? ["dependencies", "devDependencies", "peerDependencies"] : ["dependencies", "peerDependencies"]) {
    const deps = pkg.json[field];
    if (isRecord(deps)) for (const [name, spec] of Object.entries(deps)) out.push([name, spec]);
  }
  return out;
}

/**
 * Every package installed for `project`: `dependencies` / `devDependencies` (root only) / `peerDependencies`, transitively (a dependency
 * without `"lith"` of its own, e.g. a component library, still brings its commands). Each once, the nearest first.
 */
export function installedPackages(fs: ReadonlyFileSystem, project: ParsedPackage): ParsedPackage[] {
  const seen = new Set<string>([project.dir]), found: ParsedPackage[] = [];
  const queue: { readonly pkg: ParsedPackage; readonly withDev: boolean }[] = [{ pkg: project, withDev: true }];
  while (queue.length > 0) {
    const { pkg, withDev } = queue.shift()!;
    for (const [name, spec] of dependencyEntries(pkg, withDev)) {
      const dir = resolveDependency(fs, pkg.dir, name, spec);
      const dep = dir === undefined ? undefined : readPackage(fs, dir);
      if (dep === undefined || seen.has(dep.dir)) continue;
      seen.add(dep.dir);
      found.push(dep);
      queue.push({ pkg: dep, withDev: false });
    }
  }
  return found;
}

/**
 * The packages of the project that owns `file` that need a newer toolchain than `version` (their `engines.lith`), one line for each. They are
 * compiled with the declarations of this toolchain, so without this the first thing it lacks would be a type error inside of them.
 */
export function tooNewPackages(fs: ReadonlyFileSystem, file: string, version: string): string[] {
  const dir = owningPackageDir(fs, file);
  if (dir === undefined) return [];
  return installedPackages(fs, readPackage(fs, dir, true)!).flatMap(({ name, json }) => {
    const needed = neededToolchain(json["engines"]);
    if (needed === undefined || !((compareVersions(version, needed) ?? 0) < 0)) return [];
    return [`${name} ${String(json["version"])} needs lith ${needed} or newer, and this is ${version}`];
  });
}

/** The toolchain that the package owning `file` was published for, as a sentence; undefined for a file of a project. */
export function publishedFor(fs: ReadonlyFileSystem, file: string): string | undefined {
  const dir = owningPackageDir(fs, file), json = dir === undefined ? undefined : readPackage(fs, dir)?.json, needed = neededToolchain(json?.["engines"]);
  return needed === undefined ? undefined : `${String(json!["name"])} ${String(json!["version"])} was made for lith ${needed}`;
}

/** What a project sets for the macros of a package, by the name of the package. */
export type MacroOptions = Readonly<Record<string, unknown>>;

/** The options for macros of the project that owns `file`. */
export function macroOptionsOf(fs: ReadonlyFileSystem, file: string): MacroOptions {
  const dir = owningPackageDir(fs, file), project = dir === undefined ? undefined : readPackage(fs, dir, true), options = project?.lith?.macros;
  if (project === undefined || options === undefined) return {};
  const installed = new Set(installedPackages(fs, project).map((dep) => dep.name));
  for (const name of Object.keys(options)) {
    if (!installed.has(name)) throw new Error(`${project.file}: "lith.macros" configures ${name}, which is not an installed package`);
  }
  return options;
}

/** A `lith <command>` a dependency provides: the module (a real path inside `packageDir`) exports `run(args, ctx)`. */
export interface PluginCommand {
  readonly command: string;
  /** The providing package's name. */
  readonly packageName: string;
  readonly packageDir: string;
  readonly module: string;
  /** The project: the nearest directory at or above the working directory with a `package.json`. */
  readonly root: string;
  readonly packageJson: string;
  /** The providing package's `"lith": { "lib" }` (absolute), the runtime of the command program. */
  readonly lib: string | undefined;
}

/**
 * The dependency of the project containing `cwd` that declares `"lith": { "commands": { <command>: <module> } }`
 * (the same mechanism on every host). Only the project's own `dependencies` / `devDependencies` / `peerDependencies`
 * (directly, not transitively) are consulted; two packages declaring the same command is an error, none is `undefined`.
 * The command program links the providing package's `"lith": { "lib" }` when it has one.
 */
export function findPluginCommand(fs: ReadonlyFileSystem, cwd: string, command: string, triple: string): PluginCommand | undefined {
  const root = nearestPackageDir(fs, cwd);
  if (root === undefined) return undefined;
  const project = readPackage(fs, root, true)!;
  const found: PluginCommand[] = [];
  for (const [name, spec] of dependencyEntries(project, true)) {
    const dir = resolveDependency(fs, project.dir, name, spec);
    if (dir === undefined) continue;
    const dep = readPackage(fs, dir);
    const rel = dep?.lith?.commands?.[command];
    // The same package may be in several lists, or have several names here
    if (dep === undefined || rel === undefined || found.some(f => f.packageDir === dep.dir)) continue;
    const raw = posixResolve(dep.dir, rel);
    if (!fs.fileExists(raw)) throw new Error(`${dep.file}: "lith.commands.${command}" ${rel} does not exist`);
    const module = fs.realpath(raw);
    if (posixRelative(dep.dir, module).startsWith("../")) throw new Error(`${dep.file}: "lith.commands.${command}" ${rel} is outside the package`);
    const lib = dep.lith?.lib === undefined ? undefined : resolvePackageLib(fs, dep, dep.lith.lib, triple);
    found.push({ command, packageName: dep.name, packageDir: dep.dir, module, root: project.dir, packageJson: project.file, lib });
  }
  if (found.length > 1) throw new Error(`lith ${command}: provided by more than one dependency (${found.map((f) => f.packageName).join(", ")})`);
  return found[0];
}

export interface BackgroundTask {
  id: string;
  entry: string;
  kind: "refresh" | "processing";
  androidJobId: number;
}

export interface AppConfig {
  id: string;
  name: string;
  cleartextMedia?: "local-network" | string[] | undefined;
  schemes: string[];
  permissions: Map<string, string>;
  requiredCapabilities: string[];
  /** MIME types (`image/*`) other applications may share to this one (Android). None: it is no share target. */
  shareTypes: string[];
  backgroundTasks: BackgroundTask[];
  /** The `android` part besides `cleartextMedia`. */
  android: AndroidConfig;
}
/** A class that Android starts by its name when a broadcast comes: `entry` names the module whose default export gets the context and the intent. */
export interface AndroidReceiver {
  readonly entry: string;
  readonly actions: readonly string[];
  /** Other applications may send to it. The system always can. */
  readonly exported: boolean;
  /** What a sender must have. */
  readonly permission: string | undefined;
  /** A value with `@` is a resource: `"android.appwidget.provider": "@xml/clock"`. */
  readonly metadata: ReadonlyMap<string, string>;
}
export interface AndroidConfig {
  /** Java libraries, and the directory with the resources of the application, as absolute paths. */
  readonly jars: readonly string[];
  readonly resources: string | undefined;
  readonly receivers: readonly AndroidReceiver[];
}

// A subnet must be at least as specific as the allowed range containing its address.
function mediaRangePrefix(host: string): number {
  if (host === "::1") return 128;
  if (/^f[cd][\da-f]{2}:/.test(host)) return 7;
  if (/^fe[89ab][\da-f]:/.test(host)) return 10;
  const [a, b] = host.split(".").map(Number);
  if (a === 127 || a === 10) return 8;
  if (a === 172 && b! >= 16 && b! <= 31) return 12;
  if (a === 192 && b === 168 || a === 169 && b === 254) return 16;
  if (a === 100 && b! >= 64 && b! <= 127) return 10;
  return Infinity;
}

function networkAddress(host: string, prefix: number): string {
  const v6 = host.includes(":");
  const width = v6 ? 16 : 8, radix = v6 ? 16 : 10;
  const words = host.split(v6 ? ":" : ".");
  if (v6 && host.includes("::")) {
    const gap = words.indexOf("");
    while (words.length < 8) words.splice(gap, 0, "0");
  }
  const base = words.map((word, i) => {
    const bits = Math.max(0, Math.min(width, (i + 1) * width - prefix));
    return (parseInt(word || "0", radix) & (-1 << bits)).toString(radix);
  }).join(v6 ? ":" : ".");
  return v6 ? URL.parse("http://[" + base + "]")!.hostname.slice(1, -1) : base;
}

function cleartextMedia(file: string, android: unknown): AppConfig["cleartextMedia"] {
  if (android === undefined) return undefined;
  if (!isRecord(android)) throw new Error(file + ": android must be an object");
  const raw = android.cleartextMedia;
  if (raw === undefined || raw === "local-network") return raw;
  const field = "android.cleartextMedia";
  const hosts = stringList(file, field, raw)!;
  const error = file + ": " + field + ": ";
  if (!hosts.length) throw new Error(error + "expected a non-empty host list or local-network");
  return [...new Set(hosts.map(entry => {
    const wildcard = entry.startsWith("*.");
    const [name = "", length, extra] = (wildcard ? entry.slice(2) : entry).split("/");
    const invalid = error + entry + " must be a host, *.domain or CIDR network without scheme, port or path";
    if (entry === "*") throw new Error(error + "* would permit every host");
    // URL validates and canonicalizes IPv6, including embedded dotted IPv4.
    const v6 = name.includes(":");
    if (v6 ? !/^[\da-fA-F:.]+$/.test(name) : name.length > 253 ||
        name.split(".").some(s => !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(s))) throw new Error(invalid);
    const url = URL.parse(v6 ? "http://[" + name + "]" : "http://" + name);
    if (!url) throw new Error(invalid);
    let host = v6 ? url.hostname.slice(1, -1) : url.hostname;
    if (!v6 && host !== name.toLowerCase()) throw new Error(invalid); // no shorthand, hex or octal IPv4
    const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(host);
    if (mapped) host = [mapped[1]!, mapped[2]!].flatMap(s => [parseInt(s, 16) >> 8, parseInt(s, 16) & 255]).join(".");
    if (!host.includes(":") && !/^[\d.]+$/.test(host)) {
      if (length !== undefined) throw new Error(error + entry + " requires an IP address before the CIDR prefix");
      return (wildcard ? "*." : "") + host;
    }
    if (wildcard) throw new Error(error + "wildcards require a domain name");
    const max = v6 ? 128 : 32;
    if (length !== undefined && (extra !== undefined || !/^(0|[1-9]\d*)$/.test(length) || Number(length) > max))
      throw new Error(error + entry + " requires a decimal prefix length from 0 to " + max + " without a sign or leading zeros");
    // InetAddress folds mapped IPv6 into IPv4. Keep the equivalent prefix in the same family.
    const prefix = (length === undefined ? max : Number(length)) - (mapped ? 96 : 0);
    if (prefix < mediaRangePrefix(host))
      throw new Error(error + entry + " must be wholly within a local range or 100.64.0.0/10 (public IP addresses are forbidden)");
    if (length === undefined) return host;
    const base = networkAddress(host, prefix);
    if (base !== host) throw new Error(error + entry + " has host bits set. Did you mean " + base + "/" + prefix + "?");
    return host + "/" + prefix;
  }))];
}

const javaName = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/;
function androidConfig(file: string, raw: unknown): AndroidConfig {
  const android = raw === undefined ? {} : raw, dir = posixDirname(file);
  if (!isRecord(android)) throw new Error(file + ": android must be an object");
  const path = (p: string): string => posixResolve(dir, p), items = android.receivers ?? [];
  if (!Array.isArray(items)) throw new Error(file + ": android.receivers must be a list");
  const receivers = (items as unknown[]).map((item): AndroidReceiver => {
    const wrong = (what: string): never => { throw new Error(file + ": android.receivers: " + what); };
    if (!isRecord(item) || typeof item.entry !== "string" || !/^[A-Za-z_]\w*$/.test(item.entry) || item.entry === "main") return wrong("entry must name an entry that is not main, and be a name in Java");
    for (const key of Object.keys(item)) if (!["entry", "actions", "exported", "permission", "metadata"].includes(key)) wrong("unknown field " + key);
    const actions = stringList(file, "android.receivers.actions", item.actions) ?? [], metadata = item.metadata ?? {};
    if (!actions.every(a => javaName.test(a))) wrong("invalid action");
    if (item.exported !== undefined && typeof item.exported !== "boolean") wrong("exported must be true or false");
    if (item.permission !== undefined && (typeof item.permission !== "string" || !javaName.test(item.permission))) wrong("invalid permission");
    if (!isRecord(metadata)) return wrong("metadata must be an object of strings");
    return { entry: item.entry, actions, exported: item.exported === true, permission: item.permission as string | undefined,
      metadata: new Map(Object.entries(metadata).map(([k, v]) => [k, nonEmptyString(file, "android.receivers.metadata." + k, v)])) };
  });
  if (new Set(receivers.map(r => r.entry)).size !== receivers.length) throw new Error(file + ": android.receivers: two with one entry");
  return { jars: (stringList(file, "android.jars", android.jars) ?? []).map(path), receivers,
    resources: android.resources === undefined ? undefined : path(nonEmptyString(file, "android.resources", android.resources)) };
}

export function parseAppConfig(file: string, text: string): AppConfig {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(file + ": expected app object");
  const id = nonEmptyString(file, "id", value.id);
  const identifier = /^[A-Za-z][\w-]*(\.[A-Za-z][\w-]*)+$/;
  if (!identifier.test(id)) throw new Error(file + ": invalid app id");
  const schemes = stringList(file, "schemes", value.schemes) ?? [];
  if (schemes.some(s => !/^[A-Za-z][A-Za-z0-9+.\-]*$/.test(s))) throw new Error(file + ": invalid scheme");
  const shareTypes = stringList(file, "shareTypes", value.shareTypes) ?? [];
  if (shareTypes.some(t => !/^(\*\/\*|[\w.+-]+\/(\*|[\w.+-]+))$/.test(t))) throw new Error(file + ": invalid shareTypes");
  const permissions = new Map<string, string>();
  if (value.permissions !== undefined) {
    if (!isRecord(value.permissions)) throw new Error(file + ": invalid permissions");
    for (const [k, v] of Object.entries(value.permissions)) {
      if (!k) throw new Error(file + ": empty permission name");
      permissions.set(k, nonEmptyString(file, k, v));
    }
  }
  const tasks: BackgroundTask[] = [];
  const items = value.backgroundTasks ?? [];
  if (!Array.isArray(items)) throw new Error(file + ": invalid backgroundTasks");
  for (const item of items as unknown[]) {
    if (!isRecord(item) || typeof item.id !== "string" || !identifier.test(item.id) ||
        typeof item.entry !== "string" || !entryName.test(item.entry) || item.entry === "main" ||
        (item.kind !== "refresh" && item.kind !== "processing") || typeof item.androidJobId !== "number" ||
        !Number.isInteger(item.androidJobId) || item.androidJobId < 0 || item.androidJobId > 2147483647 ||
        tasks.some(t => t.id === item.id || t.androidJobId === item.androidJobId)) {
      throw new Error(file + ": invalid or duplicate background task");
    }
    tasks.push({ id: item.id, entry: item.entry, kind: item.kind, androidJobId: item.androidJobId });
  }
  return { id, name: nonEmptyString(file, "name", value.name), schemes, permissions, shareTypes, backgroundTasks: tasks,
    cleartextMedia: cleartextMedia(file, value.android),
    android: androidConfig(file, value.android),
    requiredCapabilities: stringList(file, "requiredCapabilities", value.requiredCapabilities) ?? [] };
}

/** `firmware.json` of the Android firmware shipped in the toolchain prefix: { application, receiver? (a Java class), components (manifest XML), sources (`.java` dirs), optional? (classes for the programs that require them) }. */
export function parseFirmware(file: string, text: string): { application: string; backgroundRunner: string | undefined; receiver: string | undefined; components: string[]; sources: string[]; optional: string[] } {
  const r: unknown = JSON.parse(text);
  const list = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string" && x !== "");
  const strings = (v: unknown): v is string[] => list(v) && v.length > 0;
  const optional = isRecord(r) ? r.optional ?? [] : [];
  if (!isRecord(r) || typeof r.application !== "string" || !/^[\w.$]+$/.test(r.application) || !(r.backgroundRunner === undefined || typeof r.backgroundRunner === "string" && r.backgroundRunner !== "") || !(r.receiver === undefined || typeof r.receiver === "string" && javaName.test(r.receiver)) || !strings(r.components) || !strings(r.sources) ||
      !list(optional) ||
      r.sources.some(d => d.startsWith("/") || d.split("/").includes(".."))) {
    throw new Error(file + ": expected { application, backgroundRunner?, receiver?, components[], sources[], optional[]? }");
  }
  return { application: r.application, backgroundRunner: r.backgroundRunner as string | undefined, receiver: r.receiver as string | undefined, components: r.components, sources: r.sources, optional };
}

const entryName = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

export function namedEntries(fs: ReadonlyFileSystem, config: string, main: string | undefined,
  args: ReadonlyMap<string, string>, app?: AppConfig): Map<string, string> {
  const entries = new Map<string, string>();
  const add = (name: string, file: string): void => {
    if (!entryName.test(name) || !file || !fs.fileExists(file)) throw new Error("invalid entry " + name + "=" + file);
    const path = fs.realpath(file);
    if (entries.has(name) && entries.get(name) !== path) throw new Error("conflicting entry " + name);
    entries.set(name, path);
  };

  const text = fs.readFileUtf8(config);
  if (text?.includes("lithCompilerOptions")) {
    // Preserve quoted strings when stripping JSONC comments and trailing commas.
    const json = text.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, s => s[0] === '"' ? s : " ")
      .replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, s => s === "," ? "" : s);
    const root: unknown = JSON.parse(json);
    if (isRecord(root) && isRecord(root.lithCompilerOptions) && root.lithCompilerOptions.entrypoints !== undefined) {
      const raw = root.lithCompilerOptions.entrypoints;
      if (!isRecord(raw)) throw new Error(config + ": expected entrypoints object");
      for (const [name, file] of Object.entries(raw)) add(name, posixResolve(posixDirname(config), nonEmptyString(config, name, file)));
    }
  }
  if (!entries.size && !args.size && !app) return entries;
  if (main) add("main", main);
  for (const [name, file] of args) add(name, file);
  for (const { entry } of app === undefined ? [] : [...app.backgroundTasks, ...app.android.receivers]) {
    if (!entries.has(entry)) throw new Error("unknown background entry " + entry);
  }
  if (!entries.size && !app) return entries;
  const first = entries.get("main");
  if (!first) throw new Error("named entries require main");
  if (new Set(entries.values()).size !== entries.size) throw new Error("duplicate entry module");
  return new Map([["main", first], ...entries]);
}
