// @typelith/compiler/driver: native app modules (`lith:native:<name>`), derived from the liblith.a manifest.
//   Manifest rows with `rt:1` and `{k:"fn"}` / `{k:"class"}` are grouped into modules by `m` (the `lith:native:<name>` written by lith-macros),
//   validated, and turned into declaration text (`declare module "lith:native:<name>" { … }`). The driver writes it as a content-addressed `.d.ts`.
//   The front end registers it as a platform module through ProjectSpec.appModules
//   (specifier and ModuleKey `lith:native:<name>`, visible only to the packages the manifest names; fe/spec/module-keys.ts).
// The back end (emit/runtime/m5-native-app.ts) reads the same rows and maps the specifier to a ModuleKey with the same nativeModuleKey (fe/spec/module-keys.ts).
// Platform modules stay registered by the platform table. tools/gen.mjs generates std's internal-system.d.ts from the same manifest.
// An opaque handle is declared as class `Opaque` in each module that uses it. The back end binds it to the runtime TYPE_OPAQUE by the manifest `opaque` kind.

import { compareLex, type ModuleKey } from "../../hir/ids.ts";
import type { FrontendSuccessOutput } from "../../fe/session-types.ts";
import { evalRequests, moduleRequests, moduleEvalOrder } from "../../fe/assemble/module-order.ts";
import { readPackage, type AppConfig } from "./lith-config.ts";
import { ANDROID_FIELDS } from "../../fe/spec/package-manifest.ts";
import { exported } from "../../fe/spec/resources.ts";
import type { AbiRecord, AbiRecordField } from "../../emit/runtime/rt-signature.ts";
import { projectionName } from "../../emit/runtime/rt-signature.ts";
import { sha256Utf8 } from "../../hir/shared/hash.ts";
import { PLATFORM_MODULE_TABLE, isAppSpecifier, posixDirname, posixJoin, posixNormalize, type AppModuleFile } from "../../fe/spec/module-keys.ts";
import type { ReadonlyFileSystem } from "../../fe/base.ts";
import type { ManifestRow, ShardIndex } from "../toolchain/archive.ts";
import { selectSlots } from "../toolchain/cas/slots.ts";
import type { DriverHost } from "../host.ts";
import type { TargetOs } from "../../util/target.ts";

/** Boundary type in the manifest (the `kind` vocabulary of lith-macros native.rs). An unknown kind is an error. */
export interface AppType {
  readonly kind: string;
  readonly repr?: string | undefined;
  readonly name?: string | undefined;
  readonly element?: string | undefined;
  readonly mutable?: boolean | undefined;
  readonly key?: AppType | undefined;
  readonly value?: AppType | undefined;
  readonly ok?: AppType | undefined;
  readonly args?: readonly AppType[] | undefined;
  readonly result?: AppType | undefined;
}

export interface AppField {
  readonly name: string;
  readonly type: AppType;
  readonly readonly: boolean;
}

export interface AppClass {
  readonly name: string;
  readonly fields: readonly AppField[];
}

export interface AppBinding {
  readonly name: string;
  readonly symbol: string;
  readonly params: readonly { readonly name: string; readonly type: AppType }[];
  readonly result: AppType;
  readonly className: string | undefined;
  readonly isStatic: boolean;
  readonly isCtor: boolean;
}

/** One native app module: specifier, classes, functions and methods. */
export interface AppModule {
  /** Rust class names and entry rows use the crate identity, even when the import name differs. */
  readonly source: string;
  readonly ownerPackage?: string | undefined;
  readonly specifier: string;
  readonly classes: readonly AppClass[];
  readonly bindings: readonly AppBinding[];
  readonly records: readonly AbiRecord[];
}

const NUMBERS = new Set(["i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64", "isize", "usize", "f32", "f64"]);
const VIEWS = new Map([
  ["u8", "Uint8Array"], ["i8", "Int8Array"], ["u16", "Uint16Array"], ["i16", "Int16Array"],
  ["u32", "Uint32Array"], ["i32", "Int32Array"], ["f32", "Float32Array"], ["f64", "Float64Array"],
]);
const IDENT = /^[A-Za-z_$][\w$]*$/;

function fail(specifier: string, message: string): never {
  throw new Error(`native app module ${specifier} in the liblith.a manifest: ${message}`);
}

function record(m: string, v: unknown, what: string): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(m, `${what} is not an object`);
}

function list(m: string, v: unknown, what: string): unknown[] {
  return Array.isArray(v) ? v : fail(m, `${what} is not an array`);
}

function ident(m: string, v: unknown): string {
  return typeof v === "string" && IDENT.test(v) ? v : fail(m, `invalid identifier ${String(v)}`);
}

/** Validates one boundary type. */
function appType(m: string, input: unknown, depth = 0): AppType {
  if (depth > 64) fail(m, "type nesting exceeds 64 levels");
  const v = record(m, input, "type");
  const child = (x: unknown): AppType => appType(m, x, depth + 1);
  const kind = v["kind"];
  switch (kind) {
    case "number": {
      const repr = v["repr"];
      if (typeof repr !== "string" || !NUMBERS.has(repr)) fail(m, `unknown number representation ${String(repr)}`);
      return { kind, repr };
    }
    case "bigint": {
      const repr = v["repr"];
      if (repr !== undefined && repr !== "i64" && repr !== "u64") fail(m, `unknown bigint representation ${String(repr)}`);
      return repr === undefined ? { kind } : { kind, repr };
    }
    case "bool": case "void": case "string": case "bytes": case "any": case "opaque": case "reader": case "writer":
      return { kind };
    case "shared_bytes":
      if (Object.keys(v).length !== 1) fail(m, "shared_bytes has no view or element modifiers");
      return { kind };
    case "record":
      if (Object.keys(v).some(k => k !== "kind" && k !== "name")) fail(m, "record references carry a name only");
      return { kind, name: ident(m, v["name"]) };
    case "class":
      return { kind, name: ident(m, v["name"]) };
    case "view": {
      const element = v["element"];
      if (typeof element !== "string" || !VIEWS.has(element)) fail(m, `unknown view element ${String(element)}`);
      return { kind, element, mutable: v["mutable"] === true };
    }
    case "array": case "option": case "async": case "stream": case "sink": case "port":
      return { kind, value: child(v["value"]) };
    case "table":
      return { kind, key: child(v["key"]), value: child(v["value"]) };
    case "result":
      return { kind, ok: child(v["ok"]) };
    case "function":
      return { kind, args: list(m, v["args"], "function.args").map(child), result: child(v["result"]) };
    default:
      return fail(m, `unknown type kind ${String(kind)}`);
  }
}

/** TS spelling of a type. `input` marks values that TS passes to Rust (parameters, callback results): there `bytes` also accepts a Uint8Array window (lith-core decodes it). */
function tsOf(t: AppType, input = false): string {
  const same = (x: AppType | undefined): string => tsOf(x!, input);
  switch (t.kind) {
    case "number": return "number";
    case "bigint": return "bigint";
    case "bool": return "boolean";
    case "void": return "void";
    case "string": return "string";
    case "any": return "unknown";
    case "shared_bytes": return "SharedArrayBuffer";
    case "record": return t.name!;
    case "bytes": return input ? "(ArrayBuffer | Uint8Array)" : "Uint8Array";
    case "opaque": return "Opaque";
    case "class": return t.name!;
    case "view": return VIEWS.get(t.element!)!;
    case "array": return `Array<${same(t.value)}>`;
    case "table": return `Map<${same(t.key)}, ${same(t.value)}>`;
    case "option": return `(${same(t.value)} | undefined)`;
    case "async": return `Promise<${same(t.value)}>`;
    case "stream": return `AsyncIterable<${same(t.value)}>`;
    case "sink": return `WritableStream<${same(t.value)}>`;
    case "reader": return "ReadableStream<Uint8Array>";
    case "writer": return "WritableStream<Uint8Array>";
    case "result": return same(t.ok); // the error channel is throw / reject, not a tuple
    case "port": return `(value: ${tsOf(t.value!, !input)}) => void`;
    case "function": return `(${(t.args ?? []).map((a, i) => `arg${i}: ${tsOf(a, !input)}`).join(", ")}) => ${same(t.result)}`;
    default: throw new Error(`app type ${t.kind}`);
  }
}

export function mentions(t: AppType, kind: string): boolean {
  if (t.kind === kind) return true;
  return [t.key, t.value, t.ok, t.result, ...(t.args ?? [])].some((c) => c !== undefined && mentions(c, kind));
}

// RecordOut. Offsets address payloads. Optional fields have a one-byte
// presence tag before the aligned payload. Owned carriers publish their C
// size explicitly, never a Rust Vec/String layout.
const FIELD_SIZE = new Map([["bool", 1], ["u32", 4], ["i64", 8], ["f64", 8]]);
function appRecord(m: string, row: Record<string, unknown>): AbiRecord {
  const name = ident(m, row["name"]);
  const projection = row["projection"];
  if (projection !== "object" && projection !== "class") fail(m, name + ": invalid projection");
  const names = new Set<string>();
  let end = 0, align = 1;
  const rounded = (value: number, by: number): number => Math.ceil(value / by) * by;
  const fields = list(m, row["fields"], name + ".fields").map((raw): AbiRecordField => {
    const f = record(m, raw, name);
    const field = ident(m, f["name"]);
    const kind = f["kind"], optional = f["optional"], size = f["size"];
    if (names.has(field) || typeof kind !== "string" || typeof optional !== "boolean") fail(m, name + ": invalid field " + field);
    names.add(field);
    const owned = kind === "OwnedBytes" || kind === "LithString";
    const ownership = owned ? "consume_linear" : "borrow";
    const width = owned ? 8 : FIELD_SIZE.get(kind);
    if (!width || typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 ||
        size !== width || f["ownership"] !== ownership) fail(m, field + ": invalid kind, size or ownership");
    const offset = rounded(end + (optional ? 1 : 0), width);
    if (f["align"] !== width || f["offset"] !== offset) fail(m, field + ": invalid alignment or offset");
    align = Math.max(align, width);
    end = offset + size;
    return { name: field, kind, offset, align: width, size, optional, ownership };
  });
  const size = rounded(end, align);
  if (!fields.length || !Number.isSafeInteger(size) || row["align"] !== align || row["size"] !== size) fail(m, name + ": invalid record layout");
  const source = row["source"];
  if (source !== undefined && (projection !== "class" || typeof source !== "string" ||
      PLATFORM_MODULE_TABLE.get(source)?.visibility !== "public")) fail(m, name + ": invalid class source");
  return { m, name, projection, size, align, fields, source };
}

/** Manifest rows → native app modules (`rt:1` rows grouped by `m`). Specifiers are sorted, so the result is deterministic. */
export function appModulesOf(rows: readonly ManifestRow[]): AppModule[] {
  const declarations = new Map<string, { specifier: string; ownerPackage: string }>();
  const declared = new Set<string>();
  const extension = (spec: unknown): string => {
    if (typeof spec !== "string" || !isAppSpecifier(spec) || PLATFORM_MODULE_TABLE.has(spec)) fail(String(spec), "invalid native module");
    return spec;
  };
  const groups = new Map<string, { fns: Record<string, unknown>[]; classes: Record<string, unknown>[]; records: AbiRecord[] }>();
  for (const row of rows) {
    if (row.k === "module") {
      const specifier = extension(row["m"]);
      const source = extension(row["source"] ?? specifier);
      const ownerPackage = row["owner"];
      if (typeof ownerPackage !== "string" || !/^(?:@[\w.-]+\/)?[\w.-]+$/.test(ownerPackage)) fail(specifier, "invalid native owner");
      if (declared.has(specifier) || declarations.has(source)) fail(specifier, "duplicate native module");
      declarations.set(source, { specifier, ownerPackage });
      declared.add(specifier);
      continue;
    }
    if (row.k === "record" && row["rt"] !== 1) throw new Error("invalid record version");
    if ((row.k !== "fn" && row.k !== "class" && row.k !== "record") || row["rt"] !== 1) continue;
    const m = row["m"];
    if (typeof m !== "string" || !isAppSpecifier(m)) throw new Error(`liblith.a manifest: invalid module specifier in a native row: ${String(m)}`);
    let g = groups.get(m);
    if (g === undefined) groups.set(m, (g = { fns: [], classes: [], records: [] }));
    if (row.k === "record") { g.records.push(appRecord(m, row)); continue; }
    (row.k === "fn" ? g.fns : g.classes).push(row as Record<string, unknown>);
  }
  return [...groups.keys()].map((source) => {
    const declaration = declarations.get(source);
    if (declared.has(source) && declaration?.specifier !== source) fail(source, "native module name collision");
    const group = groups.get(source)!;
    return appModule(source, declaration?.specifier ?? source, declaration?.ownerPackage, group.fns, group.classes, group.records);
  }).sort((a, b) => a.specifier < b.specifier ? -1 : 1);
}

function appModule(
  source: string, m: string, ownerPackage: string | undefined, fnRows: readonly Record<string, unknown>[], classRows: readonly Record<string, unknown>[], records: readonly AbiRecord[],
): AppModule {
  const classes = classRows.map((row): AppClass => {
    const name = ident(m, row["name"]);
    if (name === "Opaque") fail(m, "Opaque is the shared name of opaque handles and cannot be an exported native class");
    const fields = list(m, row["fields"], `${name}.fields`).map((f): AppField => {
      const r = record(m, f, "field");
      return { name: ident(m, r["name"]), type: appType(m, r["type"]), readonly: r["readonly"] === true };
    });
    return { name, fields };
  });
  const classNames = new Set(classes.map((c) => c.name));
  if (classNames.size !== classes.length) fail(m, "native classes with the same name");
  const recordNames = new Set(records.map(r => r.name));
  if (recordNames.size !== records.length || records.some(r => classNames.has(r.name) || r.name === "Opaque")) fail(m, "duplicate record name");
  const symbols = new Set<string>();
  const bindings = fnRows.map((row): AppBinding => {
    // status-out: Value entry; scalar: the C register entry of #[lith::fast] (same declaration, only the calling convention differs)
    if (row["abi"] !== "status-out" && row["abi"] !== "scalar") fail(m, `unknown entry ABI ${String(row["abi"])}`);
    const symbol = row["sym"];
    if (typeof symbol !== "string" || symbols.has(symbol)) fail(m, `entry symbol missing or duplicated: ${String(symbol)}`);
    symbols.add(symbol);
    const className = row["class"] === undefined ? undefined : ident(m, row["class"]);
    if (className !== undefined && !classNames.has(className)) fail(m, `class ${className} of the method has no class row`);
    const params = list(m, row["params"], `${symbol}.params`).map((p) => {
      const r = record(m, p, "parameter");
      return { name: ident(m, r["name"]), type: appType(m, r["type"]) };
    });
    // The key "constructor" cannot be read as row["constructor"]: on a dictionary that is Object.prototype.constructor from the prototype chain (absent in the prototype-less model, TSS8001)
    const isCtor = Object.entries(row).some(([key, v]) => key === "constructor" && v === true);
    if (isCtor && (className === undefined || row["static"] !== true)) fail(m, `${symbol}: a constructor entry must be a static entry of a class`);
    const result = appType(m, row["result"]);
    if (row["abi"] !== "status-out" && [result, ...params.map(p => p.type)].some(t => mentions(t, "record") || mentions(t, "shared_bytes"))) {
      fail(m, symbol + ": record/shared_bytes requires status-out");
    }
    return { name: ident(m, row["name"]), symbol, params, result, className, isStatic: row["static"] === true, isCtor };
  });
  const refs = (t: AppType): void => {
    if (t.kind === "record" && !recordNames.has(t.name!)) fail(m, "unknown record " + t.name);
    if (t.kind === "class" && !classNames.has(t.name!)) fail(m, `reference to class ${t.name}, which has no class row`);
    for (const c of [t.key, t.value, t.ok, t.result, ...(t.args ?? [])]) if (c !== undefined) refs(c);
  };
  for (const c of classes) for (const f of c.fields) refs(f.type);
  for (const b of bindings) {
    for (const p of b.params) refs(p.type);
    refs(b.result);
  }
  return { source, specifier: m, ownerPackage, records, classes: [...classes].sort((a, b) => (a.name < b.name ? -1 : 1)), bindings };
}

const OPAQUE_DECL = "  export class Opaque { private constructor(); private readonly __opaque: never; toString(): string; }";

/** Module declaration text (`declare module`, the shape of std/internal-system.d.ts). Members are sorted by manifest name, so it is deterministic. */
export function appDeclarations(mod: AppModule): string {
  const byName = (a: AppBinding, b: AppBinding): number => compareLex(a.name, b.name);
  const params = (b: AppBinding): string => b.params.map((p) => `${p.name}: ${tsOf(p.type, true)}`).join(", ");
  const types = [...mod.classes.flatMap((c) => c.fields.map((f) => f.type)), ...mod.bindings.flatMap((b) => [b.result, ...b.params.map((p) => p.type)])];
  const lines = [`// Generated from the liblith.a manifest (lith driver, driver/project/app-modules.ts). Do not edit.`, `declare module ${JSON.stringify(mod.specifier)} {`];
  if (types.some((t) => mentions(t, "opaque"))) lines.push(OPAQUE_DECL);
  for (const r of mod.records) {
    const args: string[] = [];
    // A structural alias carries its body across the ambient app module boundary.
    if (r.source !== undefined) lines.push(`  import type { ${r.name} } from ${JSON.stringify(r.source)};`);
    else lines.push(r.projection === "class" ? `  export class ${r.name} {` : `  export type ${r.name} = {`);
    if (r.source === undefined && r.projection === "class") lines.push("    private constructor();");
    for (const f of r.fields) {
      const type = f.kind === "OwnedBytes" ? "ArrayBuffer" : f.kind === "LithString" ? "string" : f.kind === "bool" ? "boolean" : "number";
      args.push(`v${args.length}: ${type}${f.optional ? " | undefined" : ""}`);
      if (r.source === undefined) lines.push(`    ${f.name}${f.optional ? "?" : ""}: ${type};`);
    }
    if (r.source === undefined) lines.push("  }");
    lines.push(`  function ${projectionName(r)}(${args.join(", ")}): ${r.name};`);
  }
  for (const c of mod.classes) {
    lines.push(`  export class ${c.name} {`);
    const methods = mod.bindings.filter((b) => b.className === c.name).sort(byName);
    if (!methods.some((b) => b.isCtor)) lines.push("    private constructor();");
    for (const f of c.fields) lines.push(`    ${f.readonly ? "readonly " : ""}${f.name}: ${tsOf(f.type)};`);
    for (const b of methods) {
      if (!b.isCtor) lines.push(`    ${b.isStatic ? "static " : ""}${b.name}(${params(b)}): ${tsOf(b.result)};`);
      // the ambient constructor is a body-less DECL_CTOR: `new C(…)` calls the Rust entry bound to it (program-view nativeCtorEntry)
      else lines.push(`    constructor(${params(b)});`);
    }
    lines.push("  }");
  }
  for (const b of mod.bindings.filter((x) => x.className === undefined).sort(byName)) {
    lines.push(`  export function ${b.name}(${params(b)}): ${tsOf(b.result)};`);
  }
  return [...lines, "}", ""].join("\n");
}

/** Host capabilities needed to write declaration files (a subset of DriverHost). */
export type AppModuleWriter = Pick<DriverHost, "join" | "readFileIfExists" | "mkdirp" | "writeFileAtomic">;

/**
 * Writes each module declaration to `<dir>/<content hash>/lith-native-<name>.d.ts` and returns the entries for the front end. The path is content-addressed: the same manifest gives the same path, and a file that is there is not rewritten.
 * The content hash also goes into the front end project fingerprint (projectConfigHash), so a manifest change invalidates the TIR.
 */
export function writeAppModules(host: AppModuleWriter, dir: string, mods: readonly AppModule[]): AppModuleFile[] {
  return mods.filter((mod) => !PLATFORM_MODULE_TABLE.has(mod.specifier)).map((mod) => {
    const text = appDeclarations(mod), bytes = new TextEncoder().encode(text);
    const hash = sha256Utf8(text);
    const sub = host.join(dir, hash.slice(0, 32));
    const file = host.join(sub, `${mod.specifier.replaceAll(":", "-")}.d.ts`);
    const there = host.readFileIfExists(file);
    if (there === undefined || there.length !== bytes.length || !there.every((byte, i) => byte === bytes[i])) {
      host.mkdirp(sub);
      // Atomic write: concurrent builds share the cache root, so a reader sees a complete file or none. Not flushed to the disk, which on a
      // busy one took a check a minute: what a power loss leaves is not this text, and is written again.
      host.writeFileAtomic(file, bytes, false);
    }
    return { specifier: mod.specifier, ownerPackage: mod.ownerPackage, file, hash };
  });
}
export type NativeRequirements = Map<string, string[]>;

/** Compare the entry's resolved file, so a relative import of the same file counts too. */
function androidSource(fs: ReadonlyFileSystem, dir: string, target: string): string {
  const path = posixJoin(dir, target);
  // TypeScript substitutes the source extension for an emitted JavaScript target.
  const ts = path.replace(/\.([cm]?)jsx?$/, ".$1ts");
  const source = ts !== path && fs.fileExists(ts) ? ts : ts !== path && fs.fileExists(ts + "x") ? ts + "x" : path;
  return fs.fileExists(source) ? posixNormalize(fs.realpath(source)) : source;
}

/** Only executed modules contribute build inputs. The foreground guard also follows edges before dead code removal. */
export function nativeRequirements(host: DriverHost & { readonly frontendFs: ReadonlyFileSystem },
  modules: NonNullable<FrontendSuccessOutput["moduleFiles"]>,
  reachable: ReadonlySet<string>, os: TargetOs, headless: ReadonlySet<string>,
  tracked?: { readonly fs?: ReadonlyFileSystem | undefined; readonly absent?: Set<string> | undefined },
  shards?: ShardIndex): NativeRequirements {
  const result: NativeRequirements = new Map();
  const fs = tracked?.fs;
  const packages = new Map<string, { files: Set<string>; entry: boolean; conditions: readonly string[] }>();
  for (const [key, { file, native: row, android }] of modules) {
    if (!reachable.has(key)) continue;
    if (android) {
      const pkg = packages.get(android.dir) ?? { files: new Set<string>(), entry: false, conditions: android.conditions };
      pkg.files.add(file);
      if (android.entry) pkg.entry = true;
      packages.set(android.dir, pkg);
    }
    if (!row) continue;
    if (row.platform !== undefined && row.platform !== os && !(row.platform === "darwin" && (os === "macos" || os === "ios"))) {
      throw new Error(key + ": incompatible native platform " + String(row.platform));
    }
    if (headless.has(key) && row.kind !== undefined) throw new Error("headless entry reaches " + key + " (" + String(row.kind) + ")");
    for (const kind of Object.keys(row.requires)) {
      const values = row.requires[kind]!;
      const all = result.get(kind) ?? [];
      const swift = kind === "swiftSources" || kind === "swiftModules";
      if (swift && (!row.module || !IDENT.test(row.module) || (kind === "swiftSources" && values.length !== 1))) {
        throw new Error(key + ": Swift glue is one source of a named module");
      }
      for (const value of values) {
        if ((kind === "frameworks" || kind === "importLibraries") && !/^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/.test(value)) {
          throw new Error(key + ": invalid link requirement " + value);
        }
        const swiftFile = swift ? host.join(posixDirname(file), value) : undefined;
        const item = swiftFile === undefined ? value : row.module + "=" + swiftFile;
        if (fs !== undefined && swiftFile !== undefined) {
          if (fs.fileExists(swiftFile)) {
            if (fs.readFileBytes !== undefined) fs.readFileBytes(swiftFile);
            else fs.readFileUtf8(swiftFile);
          } else {
            tracked?.absent?.add(posixNormalize(swiftFile));
          }
        }
        if (!all.includes(item)) all.push(item);
      }
      if (all.length > 0) result.set(kind, all.sort());
    }
  }
  for (const [dir, reached] of packages) {
    const reader = fs ?? host.frontendFs;
    const pkg = readPackage(reader, dir);
    if (!pkg?.lith?.android || os !== "android") continue;
    const conditions = ["types", "import", ...reached.conditions];
    for (const [entry, needs] of pkg.lith.android) {
      if (pkg.json.exports === undefined) {
        if (!reached.entry) continue;
      } else {
        const target = exported(pkg.json.exports, entry, conditions);
        if (target === undefined || !reached.files.has(androidSource(reader, dir, target))) continue;
      }
      for (const name of ANDROID_FIELDS) {
        const values = needs[name];
        if (values) result.set(name, [...new Set([...(result.get(name) ?? []), ...values])].sort());
      }
    }
  }
  if (shards !== undefined) {
    // Non-base shards (e.g. lapis-camera linking AVFoundation) carry link rows instead of a Swift binding's $native;
    // include their frameworks here so `--requirements` matches the frameworks linked into the binary.
    const selected = new Set(selectSlots(Object.fromEntries(shards.slots), [...reachable]));
    const extra = shards.rows
      .filter(row => row.k === "link" && row["os"] === os && typeof row["framework"] === "string"
        && typeof row["shard"] === "string" && selected.has(row["shard"]) && !shards.slots.get(row["shard"])?.always)
      .map(row => row["framework"] as string);
    if (extra.length) result.set("frameworks", [...new Set([...result.get("frameworks") ?? [], ...extra])].sort());
  }
  return result;
}

/** Walk value edges before dead-code removal can hide a forbidden dependency.
 * Include T5 resolved symbols, source re-exports, dynamic imports and child workers. */
export function headlessClosure(fe: FrontendSuccessOutput, entries: ReadonlyMap<string, number>, app: AppConfig): Set<string> {
  const out = new Set<string>();
  for (const { entry } of [...app.backgroundTasks, ...app.android.receivers]) {
    const index = entries.get(entry) ?? -1;
    const root = fe.program.entryModules[index];
    if (!root || index <= 0) throw new Error("missing headless entry " + entry);
    const order = moduleEvalOrder([root, ...fe.program.entryInitOrders[index]!], mod => {
      const hir = fe.hirModules.get(mod);
      const tir = fe.tirModules.get(mod);
      return [...(tir ? evalRequests(tir, fe.tirModules) : []), ...(hir ? moduleRequests(hir) : []),
        ...(fe.workerTargets?.get(mod) ?? [])];
    }, () => true);
    for (const mod of order) out.add(mod);
  }
  return out;
}

export function encodeRequirements(needs: NativeRequirements): string {
  const requirements: Record<string, string[]> = {};
  for (const [key, values] of needs) requirements[key] = values;
  return JSON.stringify(requirements, null, 2) + "\n";
}
