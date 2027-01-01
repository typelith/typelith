import { MACOS_MINIMUM_FLAG, rustTriple } from "../../util/target.ts";
import { posixDirname } from "../../fe/spec/module-keys.ts";
export { rustTriple };
import { clangOf, linuxGnu, linuxMusl, linuxMuslSysroot, linuxSysroot, manifestOS, targetDescription } from "../toolchain/toolchain.ts";
import { LAYOUT_HASH } from "../toolchain/layout-hash.gen.ts";
import { selectSlots } from "../toolchain/cas/slots.ts";
import { hashParts } from "../cache/keys.ts";
import { fixedInteger, loadAbiManifest, type AbiManifestV1 } from "../../emit/runtime/rt-signature.ts";
// @typelith/compiler/driver toolchain discovery: it reads only the toolchain prefix named by LITH_HOME, or paths the caller gives explicitly.
// The code holds no path into a repository checkout (crates/, out/, target/). It also reads the manifest rows of liblith.a (archive.ts: ar member headers + manifest sections) to get the layout hash, guard symbol and AbiManifestV1.
//
// Prefix layout:
//   <LITH_HOME>/lib/lith/<rust triple>/liblith.a, lithalloc.o; <LITH_HOME>/bin/clang (with lld).

import type { NativeAppClass, NativeAppFn, ScalarType } from "../../emit/runtime/m5-native-app.ts";
import { appModulesOf, mentions, type AppModule, type AppType } from "./app-modules.ts";
import { checkDistinct, readNativeLibrary, type NativeLibrary } from "../toolchain/native-library.ts";
import type { CliHost } from "../cli-host.ts";
import { archiveStampPath, SHARDS_STAMP, readStamp, shardIndex, decodeSymbolIndex, type ShardIndex, scanArchiveManifest, objectSymbols, type InlineMember, type ManifestRow, type ObjectSymbols, type SymbolIndex } from "../toolchain/archive.ts";
import type { DriverHost } from "../host.ts";
import { mobileLinker, type DeploymentTarget, type TargetSpec } from "../packaging/mobile.ts";

export interface Toolchain extends CodegenToolchain {
  readonly napiExports?: string | undefined;
  readonly allocator: string;
  readonly linker: string;
  readonly linkerFlags?: readonly string[] | undefined;
  readonly systemLibs: readonly string[];
  readonly dsymutil?: string | undefined;
}

export interface CodegenToolchain {
  readonly platform: string;
  readonly darwin?: TargetSpec | undefined;
  readonly providerArchives?: readonly string[] | undefined;
  /** LLVM target triple (for TargetMachine). */
  readonly triple: string;
  readonly cpu: string;
  readonly features: string;
  readonly liblith: string;
}

export interface LiblithManifest {
  readonly pointerWidth: 32 | 64;
  readonly inlineMembers?: readonly InlineMember[];
  /** The driver builds for inspection. No row says it: every runtime can be inspected. */
  readonly inspect?: boolean | undefined;
  /** Entries that register a debugger with a part of the runtime (`{k:"debugger"}` rows). Only the `main` of an inspected program names them. */
  readonly debuggers: readonly string[];
  readonly gui?: boolean;
  readonly hot?: boolean | undefined;
  readonly triple: string;
  /** Target CPU recorded in the `.a` runtime manifest row (undefined -> `cpuBaseline`). */
  readonly cpu?: string | undefined;
  /** Target features recorded in the `.a` runtime manifest row. */
  readonly features?: string | undefined;
  readonly layoutHash: bigint;
  readonly layoutSymbol: string;
  readonly abi: AbiManifestV1;
  /** Entries and classes of native app modules (the `{k:"fn"}` / `{k:"class"}` rows with `rt:1` that lith-macros writes into the archive; m5-native-app.ts). */
  readonly nativeFns: readonly NativeAppFn[];
  readonly nativeClasses: readonly NativeAppClass[];
  /** `{k:"link"}` rows of the manifest (system libraries and frameworks written by each crate's build.rs, per target OS); merged with systemLibs at link time (link.ts). */
  readonly links: readonly LinkRow[];
  /** Native app modules derived from the manifest (`lith:native:<name>`, except `lith:internal:system` of the platform module table; driver/project/app-modules.ts): the front end registers them and uses the generated declarations. */
  readonly appModules: readonly AppModule[];
  /** Advice for imports missing from this runtime. */
  readonly moduleHints: ReadonlyMap<string, string>;
  /** `{k:"abi"}` rows of the manifest (name → version; one name with different versions is an error at read time). */
  readonly abis: ReadonlyMap<string, number>;
}

export interface LinkRow {
  readonly os: string;
  readonly lib?: string | undefined;
  readonly framework?: string | undefined;
  /** Android links beside the archive. Linux loads by path beside the program. */
  readonly shared?: string | undefined;
  /** The command that builds this `shared` library; the target triple follows it. A library we build has a licence file beside it. */
  readonly build?: string | undefined;
  /** Additional C embedding entry provided by this archive. */
  readonly export?: string | undefined;
  /** Windows: the subsystem a release program with this archive is linked for. */
  readonly subsystem?: "windows" | undefined;
}

/** Linker arguments of this platform from the manifest link rows (Node platform → manifest os: darwin → macos). */
export function manifestLinkFlags(links: readonly LinkRow[], platform: string): string[] {
  const os = manifestOS(platform);
  const out: string[] = [];
  for (const r of links) {
    if (r.os !== os) continue;
    if (r.framework !== undefined) out.push("-framework", r.framework);
    else if (r.lib !== undefined) out.push(`-l${r.lib}`);
  }
  return out;
}

/** File names, or paths beside an archive for the APK linker. */
export function sharedLibraries(links: readonly LinkRow[], platform: string, archive?: string): string[] {
  const os = manifestOS(platform);
  const names = new Set(links.flatMap(row => row.os === os && row.shared !== undefined ? [row.shared] : []));
  return [...names].map(name => {
    if (typeof name !== "string" || !/^lib[\w.-]+\.so$/.test(name)) throw new Error("illegal shared library name " + name);
    return archive === undefined ? name : archive.replace(/[^/\\]*$/, "") + name;
  });
}

/** Use the selected rows, even for --lib. Shards live one directory below the target's shared libraries. */
export function runtimeLibraries(host: DriverHost, over: ToolchainOverrides, triple: string, links: readonly LinkRow[], output: string) {
  if (targetDescription(triple).platform !== "linux") return [];
  return sharedLibraries(links, "linux").map(name => {
    const dir = prefixTarget(host, over, triple);
    const file = host.join(dir ?? "$LITH_HOME/lib/lith/" + triple, name);
    const to = host.join(posixDirname(output), name);
    if (to === output) throw Error("the output has the same name as a shared library " + output);
    const notice = file + ".licenses.txt";
    const build = links.find(row => row.shared === name)?.build;
    const fix = build === undefined ? "Install " + name : "Run " + build + " " + triple;
    if (!dir || !host.exists(file)) throw Error(`error[LITH-TC-002]: missing ${file}. ${fix}`);
    const listed = host.exists(notice);
    if (build !== undefined && !listed) throw Error(`error[LITH-TC-002]: missing ${notice}. ${fix}`);
    return { file, to, notice: listed ? notice : undefined };
  });
}

/** CPU baseline: x86-64-v3 (Android x64 uses x86-64-v2) / Armv8.2-A; macOS arm64 uses apple-m1, as in packages/llvm/test/hello-link.test.mjs. */
export function cpuBaseline(platform: string, arch: string): string {
  // Android x86_64 (emulators, ChromeOS) has no AVX2 guarantee: SSE4.2 baseline (liblith.toml).
  if (arch === "x64") return platform === "android" ? "x86-64-v2" : "x86-64-v3";
  return platform === "darwin" ? "apple-m1" : "generic";
}

export interface ToolchainOverrides {
  readonly mobile?: DeploymentTarget | undefined;
  readonly linux?: { prefix: string; sysroot: string } | undefined;
  readonly index?: ShardIndex | undefined;
  readonly shards?: readonly string[] | undefined;
  /** Archives of the project that are linked beside the shards. */
  readonly libraries?: readonly NativeLibrary[] | undefined;
  /**
   * The toolchain prefix itself, when the host knows it without LITH_HOME (the native lith: the prefix its executable is in,
   * packages/host-native/src/prefix.ts); takes precedence over LITH_HOME.
   */
  readonly prefix?: string | undefined;
  readonly liblith?: string | undefined;
  readonly allocator?: string | undefined;
  readonly linker?: string | undefined;
  readonly dsymutil?: string | undefined;
}

/** The Xcode command line tools' dsymutil, the fallback when the prefix has none. */
export const SYSTEM_DSYMUTIL = "/usr/bin/dsymutil";

function pick(host: DriverHost, what: string, ...candidates: (string | undefined)[]): string {
  for (const c of candidates) if (c !== undefined && host.exists(c)) return c;
  throw new Error(`${what} not found; looked at: ${candidates.filter((c) => c !== undefined).join(", ") || "(LITH_HOME is not set and there is no prefix or explicit path)"}`);
}

function prefixOf(host: DriverHost, over: ToolchainOverrides): string | undefined {
  return over.prefix ?? host.env("LITH_HOME");
}

/** The prefix's directory of a target's runtime. */
export function prefixTarget(host: DriverHost, over: ToolchainOverrides, rust: string): string | undefined {
  const home = prefixOf(host, over);
  return home === undefined ? undefined : host.join(home, "lib", "lith", rust);
}

/** Even for a cross build, the host shards identify the sources of the compiler. */
export function checkArchiveSources(host: DriverHost, over: ToolchainOverrides, archive: string): void {
  const dir = prefixTarget(host, over, rustTriple(host.platform, host.arch));
  const built = readStamp(host, archiveStampPath(archive))?.sources;
  const current = dir === undefined ? undefined : readStamp(host, host.join(dir, SHARDS_STAMP))?.sources;
  if (built !== undefined && current !== undefined && built !== current) {
    throw new Error(`${archive} was built with Typelith ${built.slice(0, 12)}, this toolchain is ${current.slice(0, 12)}. Build it again with this toolchain (in a checkout: tools/lith-native.mjs).`);
  }
}

/** Resolve before the frontend, so missing target inputs cannot fall back to a host archive. */
export function linuxLinkInputs(host: DriverHost, over: ToolchainOverrides) {
  const target = over.mobile!.rust;
  const home = prefixOf(host, over);
  const dir = prefixTarget(host, over, target) ?? "$LITH_HOME/lib/lith/" + target;
  const root = linuxSysroot(host, target, home ? dir : undefined);
  const fix = "Run node tools/lith-native.mjs archive --target " + target;
  const allocator = host.join(dir, "lithalloc.o");
  for (const file of [host.join(dir, "manifest.json"), host.join(dir, "abi-manifest.json"), allocator]) {
    if (!home || !host.exists(file)) throw new Error(`error[LITH-TC-002]: missing Linux runtime file ${file}. ${fix}`);
  }
  // With a custom archive the allocator still comes from here, so its glibc counts too
  const index = { ...(over.index ?? installedIndex(host, { ...over, liblith: undefined })!), rebuild: fix };
  if (index.glibc !== root.glibc) throw new Error(`the runtime of ${dir}/manifest.json must be built with the glibc ${root.glibc} sysroot (current: ${index.glibc ?? "not recorded"}). ${fix}`);
  const linux = { prefix: home!, sysroot: root.path };
  if (over.liblith) {
    const glibc = readStamp(host, archiveStampPath(over.liblith))?.glibc;
    if (glibc !== root.glibc) throw new Error(`${over.liblith} must be built with the glibc ${root.glibc} sysroot (its stamp: ${glibc ?? "not recorded"}). Remove the custom archive. ${fix}`);
    return { index: undefined, shards: [], allocator, linux };
  }
  const shards = targetShards(host, { mobile: over.mobile, index });
  return { index, shards, allocator, linux };
}

/** The shards every program for the target links, from the prefix's catalog. */
function targetShards(host: DriverHost, over: ToolchainOverrides): readonly string[] {
  if (over.shards !== undefined) return over.shards;
  if ((!over.mobile?.darwin && over.mobile?.os !== "linux") || over.liblith !== undefined) return [];
  const index = over.index ?? installedIndex(host, over);
  return index ? shardFiles(host, index, selectShards(index, new Set())) : [];
}

function liblithCandidates(host: DriverHost, over: ToolchainOverrides): (string | undefined)[] {
  const home = prefixOf(host, over);
  const shards = targetShards(host, over);
  if (shards.length) return [shards[0]];
  return [over.liblith, home !== undefined ? host.join(home, "lib", "lith", over.mobile?.rust ?? rustTriple(host.platform, host.arch), "liblith.a") : undefined];
}

/**
 * Finds liblith.a without opening libLLVM (the manifest is read before the front end to derive native app modules; `lith check` reads it too). undefined if absent: check runs anyway (when the program imports
 * `lith:native:<name>`, the checker reports it unresolved), and resolveToolchain reports what is missing for build / run.
 */
export function locateLiblith(host: DriverHost, over: ToolchainOverrides = {}): string | undefined {
  return liblithCandidates(host, over).find((c) => c !== undefined && host.exists(c));
}

/** Assembles the toolchain from the LITH_HOME prefix and explicit overrides; `manifest` supplies cpu/features from the `.a` manifest. */
export function resolveCodegen(
  host: DriverHost,
  llvmTriple: string,
  over: ToolchainOverrides = {},
  manifest?: Pick<LiblithManifest, "cpu" | "features">,
): CodegenToolchain {
  const home = prefixOf(host, over);
  const { platform, arch } = targetDescription(over.mobile?.triple ?? llvmTriple);
  const fromHome = (...p: string[]): string | undefined => (home !== undefined ? host.join(home, ...p) : undefined);
  const defaultFeatures = platform === "linux" && arch === "arm64" ? "+v8.2a,+fp-armv8,+neon,+outline-atomics" : "";
  if (home !== undefined && over.mobile?.darwin && locateLiblith(host, over) === undefined)
    throw new Error(`error[LITH-TC-002]: no runtime shards for target '${over.mobile.rust}': ${fromHome("lib", "lith", over.mobile.rust, "manifest.json")} does not exist`
      + "\n  fix: assemble the toolchain again; prefixes without this catalog are no longer read");
  return {
    platform,
    darwin: over.mobile?.darwin,
    providerArchives: targetShards(host, over).slice(1),
    triple: over.mobile?.triple ?? llvmTriple,
    cpu: manifest?.cpu && manifest.cpu.length > 0 ? manifest.cpu : cpuBaseline(platform, arch),
    features: manifest?.features !== undefined ? manifest.features : defaultFeatures,
    liblith: pick(host, "liblith.a", ...liblithCandidates(host, over)),
  };
}

export function resolveToolchain(
  host: CliHost,
  llvmTriple: string,
  over: ToolchainOverrides = {},
  manifest?: Pick<LiblithManifest, "cpu" | "features">,
): Toolchain {
  if (over.mobile && linuxGnu(over.mobile.rust)) over = { ...over, ...linuxLinkInputs(host, over) };
  return resolveLinker(host, over, resolveCodegen(host, llvmTriple, over, manifest));
}

export function resolveLinker(host: CliHost, over: ToolchainOverrides, codegen: CodegenToolchain): Toolchain {
  const home = prefixOf(host, over);
  const rt = over.mobile?.rust ?? rustTriple(host.platform, host.arch);
  const fromHome = (...p: string[]): string | undefined => (home !== undefined ? host.join(home, ...p) : undefined);
  const dsymutil = codegen.platform !== "darwin" && codegen.platform !== "ios"
    ? undefined
    : [over.dsymutil, fromHome("bin", "dsymutil"), SYSTEM_DSYMUTIL].find((c) => c !== undefined && host.exists(c));
  const linux = over.linux ?? (over.mobile && linuxGnu(over.mobile.rust)
    ? linuxLinkInputs(host, over).linux
    : over.mobile && linuxMusl(over.mobile.rust)
      ? { prefix: home ?? "", sysroot: linuxMuslSysroot(host, over.mobile.rust, prefixTarget(host, over, over.mobile.rust)).path }
      : undefined);
  const cross = over.mobile ? mobileLinker(host, over.mobile, linux, home) : undefined;
  return {
    ...codegen,
    allocator: pick(host, "lithalloc.o", over.allocator, fromHome("lib", "lith", rt, "lithalloc.o")),
    linkerFlags: cross?.linkerFlags ?? (codegen.platform === "darwin" ? ["-fuse-ld=lld", MACOS_MINIMUM_FLAG] : undefined),
    linker: cross?.linker ?? pick(host, "clang (with lld)", over.linker, home === undefined && !host.env("LITH_LLVM") ? undefined : clangOf(host, home ?? "")),
    systemLibs: targetDescription(codegen.triple).systemLibs,
    dsymutil,
  };
}

interface RawNativeType {
  kind: string;
  repr?: string;
  element?: string;
  value?: RawNativeType;
}

interface RawNativeFn {
  completion?: boolean;
  m: string; rt?: number; abi?: string; sym: string; name: string; params: { type: RawNativeType }[]; result: RawNativeType;
  class?: string; static?: boolean; constructor?: boolean; intl?: string;
}

interface RawNativeClass {
  m: string; rt?: number; name: string; dataOffset: number;
  fields: { name: string; type: { kind: string; repr?: string }; offset: number; readonly?: boolean }[];
}

/** C types of `"abi": "scalar"` (gen_fast in lith-macros native.rs: i32 / u32 / i64 / f64 / bool; the result may also be void). */
function scalarOf(type: RawNativeType, sym: string): ScalarType {
  if (type.kind === "bool" || type.kind === "void") return type.kind;
  if (type.kind === "number" && (type.repr === "i32" || type.repr === "u32" || type.repr === "i64" || type.repr === "f64")) return type.repr;
  throw new Error(`${sym}: the scalar ABI does not pass ${type.kind}${type.repr !== undefined ? ` (${type.repr})` : ""}`);
}

/** Native app module rows of the manifest ("status-out", and "scalar" of #[lith::fast]): only `rt:1` rows; one row per symbol. */
function readNativeApps(rows: readonly ManifestRow[], apps: readonly AppModule[], pointerWidth: 32 | 64): { fns: NativeAppFn[]; classes: NativeAppClass[] } {
  const names = new Map(apps.map((mod) => [mod.source, mod.specifier]));
  // Include nested types (array<shared_bytes>, async<record>, etc.) even
  // when the top-level native parameter kinds stay unchanged.
  const typeKey = (t: AppType): string => hashParts("app-type", [
    t.kind, t.name ?? "", t.repr ?? "", t.element ?? "", String(t.mutable),
    ...[t.value, t.key, t.ok, t.result, ...(t.args ?? [])].map(x => x ? typeKey(x) : ""),
  ]);
  const signatures = new Map<string, { abiFingerprint: string; requiresProjection: boolean; recordPort: boolean; record?: import("../../emit/runtime/rt-signature.ts").AbiRecord | undefined }>();
  for (const app of apps) {
    const layouts = hashParts("record-layouts", app.records.map(r => hashParts("record", [
      r.name, r.projection, r.source ?? "", String(r.size), String(r.align),
      ...r.fields.flatMap(f => [f.name, f.kind, f.ownership, String(f.optional), String(f.offset), String(f.size), String(f.align)]),
    ])));
    for (const b of app.bindings) {
      if (signatures.has(b.symbol)) throw new Error("duplicate native symbol " + b.symbol);
      const types = [b.result, ...b.params.map(p => p.type)];
      const result = b.result.kind === "async" ? b.result.value! : b.result;
      const inputs = b.params.filter(p => mentions(p.type, "record"));
      const port = inputs.length === 1 && inputs[0]!.type.kind === "port" ? inputs[0]!.type.value : undefined;
      const recordPort = port?.kind === "record" && b.result.kind !== "async" && !mentions(result, "record");
      const target = recordPort ? port : inputs.length === 0 ? result : undefined;
      signatures.set(b.symbol, {
        recordPort,
        record: target?.kind === "record" ? app.records.find(r => r.name === target.name) : undefined,
        abiFingerprint: hashParts("binding", [layouts, ...types.map(typeKey)]),
        requiresProjection: types.some(t => mentions(t, "record")),
      });
    }
  }
  const fns = new Map<string, NativeAppFn>();
  for (const row of rows) {
    if (row.k !== "fn") continue;
    const r = row as unknown as RawNativeFn;
    if (r.rt !== 1 || (r.abi !== "status-out" && r.abi !== "scalar") || fns.has(r.sym)) continue;
    const scalar = r.abi !== "scalar" ? undefined
      : { params: r.params.map(({ type }) => type.kind === "bytes" ? "bytes" as const : scalarOf(type, r.sym)), result: scalarOf(r.result, r.sym) };
    if (r.completion !== undefined && (r.completion !== true || r.abi !== "status-out" || r.result.kind !== "async")) {
      throw new Error(r.sym + ": invalid completion entry");
    }
    const result = r.completion ? r.result.value! : r.result;
    const payload = result.kind === "option" ? result.value! : result;
    fns.set(r.sym, {
      payloadKind: payload.kind,
      completion: r.completion === true,
      scalar, ...signatures.get(r.sym)!,
      module: names.get(r.m)!, symbol: r.sym, name: r.name, paramKinds: r.params.map((x) => x.type.kind), resultKind: r.result.kind,
      paramWidths: r.params.map(({ type }) => {
        if (type.kind !== "view") return 1;
        switch (type.element) {
          case "u8": case "i8": return 1;
          case "u16": case "i16": return 2;
          case "u32": case "i32": case "f32": return 4;
          case "f64": return 8;
          default: throw new Error(`unsupported native view element ${type.element}`);
        }
      }),
      className: r.class, isStatic: r.static === true, isCtor: r.constructor === true, intlGroup: r.intl,
    });
  }
  const classes = new Map<string, NativeAppClass>();
  for (const row of rows) {
    if (row.k !== "class") continue;
    const r = row as unknown as RawNativeClass;
    if (r.rt !== 1) continue;
    const fields = r.fields.map((f) => ({
      name: f.name, kind: f.type.kind, offset: f.offset, readonly: f.readonly === true,
      repr: f.type.repr === undefined ? undefined : fixedInteger(f.type.repr, pointerWidth),
    }));
    classes.set(`${r.m}\n${r.name}`, { module: names.get(r.m)!, nativeModule: r.m, name: r.name, dataOffset: r.dataOffset, fields });
  }
  return { fns: [...fns.values()], classes: [...classes.values()] };
}

/**
 * `{k:"abi", name, v}` rows of the manifest (manifest! / manifest_abi! of lith-macros: the boundary ABI of `lith`, the Lapis `wire` version, …). A name may have only
 * one version: if two members built against different versions are in one .a, the linked program's halves disagree, so reading the manifest fails.
 */
export function readAbis(rows: readonly ManifestRow[], file: string): Map<string, number> {
  const abis = new Map<string, number>();
  for (const r of rows) {
    if (r.k !== "abi") continue;
    const name = r["name"];
    const v = r["v"];
    if (typeof name !== "string" || typeof v !== "number") throw new Error(`illegal abi row in the manifest section of ${file}: name=${String(name)} v=${String(v)}`);
    const seen = abis.get(name);
    if (seen !== undefined && seen !== v) throw new Error(`abi ${name} has two versions in the manifest section of ${file}: ${seen} and ${v}`);
    abis.set(name, v);
  }
  return abis;
}

/**
 * Manifest of liblith.a (archive.ts: standard ar member headers + the manifest section of each object): parses the runtime row (manifest_runtime!() in lith-abi/build.rs,
 * exactly one kind allowed; the AbiManifestV1 carried with the entry signatures is the only source for declaration and call emission), and collects native app modules and link rows.
 */
export function readLiblithManifest(archive: Uint8Array, file = "liblith.a", target?: TargetSpec): LiblithManifest {
  const inlineMembers: InlineMember[] = [];
  const { rows, pointerWidth } = scanArchiveManifest(archive, file, inlineMembers, target);
  return manifestFromRows(rows, file, inlineMembers, pointerWidth);
}

export function manifestFromRows(rows: readonly ManifestRow[], file: string, inlineMembers?: InlineMember[], pointerWidth: 32 | 64 | undefined = 64): LiblithManifest {
  const runtime = rows.filter((r) => r.k === "runtime");
  if (runtime.length === 0) throw new Error(`no runtime row ({"k":"runtime",…}) in the manifest section of ${file}`);
  if (runtime.length > 1) throw new Error(`${runtime.length} different runtime rows in the manifest section of ${file} (there must be exactly one runtime)`);
  const row = runtime[0] as unknown as {
    triple: string;
    cpu?: string | null;
    features?: string;
    layout?: { layoutHash?: string; layoutSymbol: string };
    abi: AbiManifestV1;
  };
  // Every other layout guard compares the archive with itself. Only this one knows what the compiler emits for.
  // It comes first: an older runtime may also carry an older schema, or no hash at all.
  const layout = row.layout?.layoutHash;
  if (layout !== LAYOUT_HASH[pointerWidth])
    throw new Error(`${file}: the runtime has ABI layout ${layout ?? "(none recorded)"}, this compiler needs ${LAYOUT_HASH[pointerWidth]}. ` +
      "They come from different builds. Installed toolchain: reinstall it, so that the compiler and its runtime match. " +
      `Source checkout: cargo build --locked -p lith-prebuild --profile lith --target ${row.triple} --config crates/lith-prebuild/liblith.toml`);
  loadAbiManifest(row.abi, pointerWidth);
  if (row.abi.layoutHash !== layout) throw new Error(file + ": ABI layoutHash mismatch");
  if (row.abi.records !== undefined) throw new Error(file + ": record rows belong to the application");
  const feature = (name: string): boolean => rows.some(r => r.k === "feature" && r["name"] === name);
  const moduleHints = new Map<string, string>();
  for (const hint of rows) {
    if (hint.k !== "moduleHint") continue;
    const modules = hint["modules"], message = hint["message"], requires = hint["feature"];
    if (!Array.isArray(modules) || typeof message !== "string" || typeof requires !== "string") throw new Error(file + ": invalid module hint");
    if (feature(requires)) continue;
    for (const name of modules) {
      if (typeof name !== "string") throw new Error(file + ": invalid module name in hint");
      moduleHints.set(name, message);
    }
  }
  const appModules = appModulesOf(rows);
  const native = readNativeApps(rows, appModules, pointerWidth);
  return {
    pointerWidth,
    ...(inlineMembers === undefined ? {} : { inlineMembers }),
    debuggers: rows.filter(r => r.k === "debugger").map(r => String(r["symbol"])),
    gui: feature("gui"),
    hot: feature("hot"),
    triple: row.triple,
    cpu: typeof row.cpu === "string" && row.cpu.length > 0 ? row.cpu : undefined,
    features: typeof row.features === "string" ? row.features : undefined,
    layoutHash: BigInt(`0x${layout}`),
    layoutSymbol: row.layout!.layoutSymbol,
    abi: { ...row.abi, records: appModules.flatMap(m => m.records) },
    nativeFns: native.fns,
    nativeClasses: native.classes,
    links: linkRows(rows),
    appModules, moduleHints,
    abis: readAbis(rows, file),
  };
}

export function linkRows(rows: readonly ManifestRow[]): LinkRow[] {
  return rows.filter((r) => r.k === "link").map((r) => ({
      os: String(r["os"]), lib: r["lib"] as string | undefined, framework: r["framework"] as string | undefined,
      ...(r["export"] === undefined ? {} : { export: r["export"] as string }),
      ...(r["shared"] === undefined ? {} : { shared: r["shared"] as string }),
      ...(r["build"] === undefined ? {} : { build: r["build"] as string }),
      ...(r["subsystem"] === "windows" ? { subsystem: "windows" as const } : {}),
    }));
}

export function installedIndex(host: DriverHost, over: ToolchainOverrides): ShardIndex | undefined {
  const home = prefixOf(host, over);
  if (!home || over.liblith !== undefined) return undefined;
  const target = over.mobile?.rust ?? rustTriple(host.platform, host.arch);
  const dir = host.join(home, "lib", "lith", target);
  const index = host.join(dir, "manifest.json");
  if (!host.exists(index)) return undefined;
  const decode = new TextDecoder();
  const installed = shardIndex(dir, target, decode.decode(host.readFile(index)),
    decode.decode(host.readFile(host.join(dir, "abi-manifest.json"))));
  return over.libraries === undefined ? installed : withLibraries(installed, over.libraries);
}

function baseRuntimeSlot(slots: ReadonlyMap<string, { readonly always: boolean }>): string {
  return slots.has("runtime") ? "runtime" : "core";
}

/** Each library is one more slot, which its modules select. Its key is its path, which no shard of the toolchain can have. */
function withLibraries(index: ShardIndex, libraries: readonly NativeLibrary[]): ShardIndex {
  checkDistinct(libraries, new Set(index.rows.flatMap(row => row.k === "module" ? [row["m"] as string, row["source"] as string] : typeof row["m"] === "string" ? [row["m"]] : [])));
  const slots = new Map(index.slots), rows = [...index.rows];
  const base = baseRuntimeSlot(slots);
  for (const library of libraries) {
    const { file } = library;
    slots.set(file, { path: file, sha256: library.sha256, always: false, requires: slots.has(base) ? [base] : [], provides: library.provides, nativeLibs: [], library });
    for (const row of library.rows) rows.push({ ...row, shard: file });
  }
  return { ...index, slots, rows };
}

/** What `--lib` or `"lith": { "lib" }` names: libraries beside the runtime of the toolchain, or one archive that replaces it. */
export function withArchives(host: CliHost, over: ToolchainOverrides, archives: readonly string[]): ToolchainOverrides {
  if (archives.length === 0) return over;
  const index = installedIndex(host, over);
  const triple = over.mobile?.rust ?? rustTriple(host.platform, host.arch);
  const want = { triple, layoutHash: LAYOUT_HASH[64], version: index?.version ?? "of this checkout" };
  const files = [...new Set(archives)];
  const libraries: NativeLibrary[] = [];
  for (const file of files) {
    checkArchiveSources(host, over, file);
    const library = readNativeLibrary(host, file, want);
    if (library !== undefined) { libraries.push(library); continue; }
    if (files.length > 1) throw new Error(`${file} has a runtime in it, which takes the place of the toolchain's: no other archive goes with it`);
    return { ...over, liblith: file };
  }
  if (index === undefined) {
    throw new Error(`${files.join(", ")}: the runtime for ${triple} is one archive, and a native module cannot be linked beside it. `
      + "Build one archive that has the runtime and the module");
  }
  return { ...over, libraries };
}

export function selectShards(index: ShardIndex, modules: ReadonlySet<string>): Map<string, string> {
  const selected = new Map<string, string>();
  for (const slot of selectSlots(Object.fromEntries(index.slots), [...modules])) {
    selected.set(slot, index.slots.get(slot)!.provides.find(spec => modules.has(spec)) ?? slot);
  }
  return selected;
}

/** What the link closure reads: the shard symbol indexes. */
export type SymbolSource = Pick<DriverHost, "join" | "exists" | "readFile">;

const symbolIndexes = new Map<string, SymbolIndex>();
function shardFix(index: ShardIndex, file: string): string {
  return index.rebuild ? file + ". " + index.rebuild : "run `lith toolchain prepare`";
}

function shardSymbols(host: SymbolSource, index: ShardIndex, slot: string): SymbolIndex {
  const desc = index.slots.get(slot)!;
  if (desc.library !== undefined) return desc.library.symbols();
  if (desc.symbols === undefined) throw new Error("error[LITH-TC-002]: runtime shard '" + slot + "' for target '" + index.target
    + "' has no symbol index\n  fix: " + shardFix(index, index.dir + "/manifest.json"));
  const file = host.join(index.dir, desc.symbols);
  const key = file + "\0" + desc.sha256;
  let table = symbolIndexes.get(key);
  if (table === undefined) {
    if (!host.exists(file)) throw new Error("error[LITH-TC-002]: missing symbol index of runtime shard '" + slot + "' for target '"
      + index.target + "'\n  fix: " + shardFix(index, file));
    table = decodeSymbolIndex(host.readFile(file), file);
    symbolIndexes.set(key, table);
  }
  return table;
}

/** What the objects a link starts from (the program's own objects) define and reference. */
export function objectReferences(objects: readonly Uint8Array[]): ObjectSymbols {
  const symbols = objects.map(objectSymbols);
  return { defined: symbols.flatMap(s => s.defined), undefined: symbols.flatMap(s => s.undefined) };
}

/** The archive members a static linker extracts, per archive in link order: starting from what the program references and does not
 * define, the first member that defines a symbol, and that member's own references. Definitions are found by binary search; only
 * extracted members' names are decoded. `took` hears of each. */
export function extractMembers(tables: readonly SymbolIndex[], program: ObjectSymbols, took?: (table: number, symbol: string) => void): Set<number>[] {
  // A reference something already linked defines never extracts a member.
  const defined = new Set(program.defined);
  const extracted = tables.map(() => new Set<number>());
  const encoder = new TextEncoder();
  const pending = [...program.undefined];
  while (pending.length > 0) {
    const symbol = pending.pop()!;
    if (defined.has(symbol)) continue;
    const query = encoder.encode(symbol);
    const at = tables.findIndex(table => table.find(query) >= 0);
    if (at < 0) continue;
    const table = tables[at]!;
    const member = table.find(query);
    if (extracted[at]!.has(member)) continue;
    extracted[at]!.add(member);
    for (const n of table.definitions(member)) defined.add(table.name(n));
    for (const n of table.references(member)) pending.push(table.name(n));
    took?.(at, symbol);
  }
  return extracted;
}

/** The shards a link needs: the module providers selected up front (`roots`, selectShards) plus every shard holding an archive
 * member the linker extracts (extractMembers); each extracted member's shard (and what it requires) joins the link. Shards already
 * selected win a symbol defined twice, since the linker sees them first. `members` gets the extracted members of each shard, by their number in its symbol index. */
export function linkShards(host: SymbolSource, index: ShardIndex, roots: ReadonlyMap<string, string>,
  program: ObjectSymbols, members = new Map<string, Set<number>>()): Map<string, string> {
  const selected = new Map(roots);
  const base = baseRuntimeSlot(index.slots);
  // shardFiles puts the base runtime archive in liblith and the rest in providerArchives (linkArgs).
  const order = [...roots.keys()].filter(slot => slot !== base);
  if (roots.has(base)) order.push(base);
  for (const slot of index.slots.keys()) if (!roots.has(slot)) order.push(slot);
  const tables = order.map(slot => ({ slot, table: shardSymbols(host, index, slot) }));
  function add(slot: string, reason: string): void {
    if (selected.has(slot)) return;
    selected.set(slot, reason);
    for (const dep of index.slots.get(slot)!.requires) add(dep, slot);
  }
  const extracted = extractMembers(tables.map(t => t.table), program, (at, symbol) => add(tables[at]!.slot, "symbol " + symbol));
  members.clear();
  tables.forEach(({ slot }, i) => members.set(slot, extracted[i]!));
  // A newly pulled provider precedes core even for references already visited.
  // Re-evaluate those bindings until no more slots can be added.
  return selected.size === roots.size ? selected : linkShards(host, index, selected, program, members);
}

/** The files of the toolchain's shards among `selected`. */
export function shardFiles(host: DriverHost, index: ShardIndex, selected: ReadonlyMap<string, string>,
  describe?: (reason: string) => string): string[] {
  const files: string[] = [];
  for (const [slot, reason] of selected) {
    if (index.slots.get(slot)!.library !== undefined) continue;
    const file = host.join(index.dir, index.slots.get(slot)!.path);
    if (!host.exists(file)) throw new Error("error[LITH-TC-002]: missing prebuilt runtime shard '" + slot +
      "' for target '" + index.target + "'\n  required by: " + (describe ? describe(reason) : reason) + "\n  fix: " + shardFix(index, file));
    if (slot === baseRuntimeSlot(index.slots)) files.unshift(file);
    else files.push(file);
  }
  return files;
}
