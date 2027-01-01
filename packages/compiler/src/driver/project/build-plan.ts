import { bindNativeApps } from "../../emit/runtime/m5-native-app.ts";
import { nativeModuleKey } from "../../fe/spec/module-keys.ts";
import { programViewOf } from "../../mir/ir/program-view.ts";
import { makeDefKey, makeModuleKey, splitModuleKey, splitDefKey, type DefKey } from "../../hir/ids.ts";
import type { BackendInput } from "../pipeline.ts";
import type { EntryForm } from "../../emit/runtime/m5-program-units.ts";
import { tripleOs } from "../../util/target.ts";
import type { CliHost } from "../cli-host.ts";
import type { ShardIndex } from "../toolchain/archive.ts";
import { linkUnwindTables } from "../toolchain/unwind-tables.ts";
import { FfiSurface } from "../commands/surface.ts";
import { hashParts } from "../cache/keys.ts";
import { ensureShards } from "./fetch-shards.ts";
import { linkRows, linkShards, objectReferences, manifestFromRows, selectShards, shardFiles,
  type LiblithManifest, type Toolchain, type SymbolSource } from "./prefix.ts";

export function runtimeNeeds(fe: BackendInput): Set<string> {
  const needs = new Set<string>(fe.program.initOrder);
  for (const key of fe.program.reachableDefs ?? []) needs.add(splitDefKey(key as DefKey).moduleKey);
  return needs;
}

// Resolve the diagnostic lazily on an actual HIR edge, without reading
// source files again. Generated imports may have no textual location.
function providerOrigin(fe: BackendInput, spec: string): string {
  if (!fe.sourceBytes || !spec.startsWith("lith:native:")) return spec;
  for (const [key, seg] of fe.hirModules) {
    for (let i = 0; i < seg.importCount; i++) {
      if (seg.getImport(i).moduleKey !== spec) continue;
      const bytes = fe.sourceBytes.get(key);
      if (!bytes) break;
      const lines = new TextDecoder().decode(bytes).split("\n");
      for (let j = 0; j < lines.length; j++) {
        const line = lines[j]!;
        if (!line.includes('"' + spec + '"') && !line.includes("'" + spec + "'")) continue;
        const col = line.indexOf("import ");
        const path = splitModuleKey(seg.moduleKey).relPath;
        return 'import "' + spec + '" (' + path + ":" + (j + 1) + ":" + ((col < 0 ? line.indexOf(spec) - 1 : col) + 1) + ")";
      }
      break;
    }
  }
  return spec;
}

export function usesNapi(fe: BackendInput): boolean {
  return fe.program.reachableDefs?.has(makeDefKey(makeModuleKey("lith", "internal:system"), "napiLoad")) === true;
}

/** Whether the program reaches a std call that opens an internet socket (a Unix socket or a parsed URL is not one). */
export function usesNetwork(fe: BackendInput): boolean {
  const { decls, reachableDefs } = fe.program, system = makeModuleKey("lith", "internal:system");
  const calls: readonly (readonly [string, readonly string[]])[] = [
    ["Http", ["connectSessionTcp", "connectWebSocket", "fetch", "fetchFile", "fetchStream", "listen", "listenWithProtocol"]],
    ["Net", ["bindUdp", "connectSocket", "connectTcp", "connectTls", "listenSocketTcp", "listenTcp", "lookup", "openUdpSocket", "resolveDns"]],
  ];
  return calls.some(([owner, names]) => {
    const cls = decls.resolveAndGet(makeDefKey(system, owner));
    return cls !== undefined && decls.membersOf(cls.id).some(id => {
      const member = decls.getDecl(id)!;
      return names.includes(member.name) && reachableDefs?.has(member.defKey) === true;
    });
  });
}

// Logical modules own bindings. Only after object emission can the symbol
// closure tell us which physical archives must be present.
export function runtimePlan(index: ShardIndex | undefined, manifest: LiblithManifest, fe: BackendInput,
  surface: FfiSurface, form: EntryForm) {
  const target = manifest.triple;
  if (index && target !== index.target) throw Error("Target mismatch: " + target + " / " + index.target);
  const modules = runtimeNeeds(fe);
  const roots = index ? selectShards(index, modules) : new Map<string, string>();
  const napi = usesNapi(fe);
  const view = programViewOf(fe.program, undefined, undefined, fe.std?.index.lib);
  const bindings = bindNativeApps(view, manifest.nativeFns, [], nativeModuleKey);
  const symbols = new Set<string>();
  const groups = new Set<string>();
  for (const [def, fn] of bindings.entries) {
    if ("opaqueToString" in fn || (fe.program.reachableDefs && !fe.program.reachableDefs.has(def as DefKey))) continue;
    symbols.add(fn.symbol);
    if (fn.intlGroup) groups.add(fn.intlGroup);
  }
  const ffi = hashParts("ffi-surface", [surface.describe(fe.hirModules, napi)]);
  const intl = [...groups].sort();
  // What must be linked although no object of the program refers to it: the anchor of Node-API, and in an Android library what the JVM
  // looks up in it (JNI_OnLoad connects the Java classes that every APK starts with).
  const anchors = napi ? ["LITH_NAPI_SYM_ANCHOR"] : [];
  if (index && form === "library" && tripleOs(target) === "android") {
    for (const link of linkRows(index.rows)) if (link.os === "android" && link.export !== undefined) anchors.push(link.export);
  }
  for (const symbol of anchors) symbols.add(symbol);
  const plan = { target, modules, roots, symbols, anchors, napi, ffi, intl };
  if (!index) return { ...plan, index, codegen: manifest };
  // Module declarations may rename their source crate. Project the
  // complete logical module (including records) through that mapping.
  const provided = new Set<string>();
  for (const slot of roots.keys()) for (const spec of index.slots.get(slot)!.provides) provided.add(spec);
  const sources = new Set(manifest.appModules.filter(app => provided.has(app.specifier) || modules.has(app.specifier))
    .map(app => app.source));
  const optional = new Set<string>();
  const rows = index.rows.filter(row => {
    const module = row["m"];
    if (typeof module !== "string") return roots.has(row["shard"] as string);
    if (row.k === "fn" && (!roots.has(row["shard"] as string) ||
      (module === "lith:internal:system" && row["name"] === "napiLoad"))) optional.add(row["sym"] as string);
    return row.k === "module" ? provided.has(module) || modules.has(module) : sources.has(module);
  });
  const declarations = manifestFromRows(rows, index.dir);
  // Dev emits a stub for each bound entry, even if it was never called.
  // Retain the module's full type surface, but only take addresses of
  // optional providers that have a reachable binding in this program.
  const nativeFns = declarations.nativeFns.filter(fn => !optional.has(fn.symbol) || symbols.has(fn.symbol));
  return { ...plan, index, codegen: { ...declarations, hot: manifest.hot, inspect: manifest.inspect, nativeFns } };
}

type Plan = ReturnType<typeof runtimePlan>;

function plannedSlots(host: SymbolSource, plan: Plan): Map<string, string> {
  if (!plan.index) return plan.roots;
  return linkShards(host, plan.index, plan.roots, { defined: [], undefined: [...plan.symbols] });
}

export async function preflight(host: CliHost, plan: Plan, fe: BackendInput): Promise<void> {
  if (!plan.index) return;
  const slots = plannedSlots(host, plan);
  await ensureShards(host, plan.index, slots);
  shardFiles(host, plan.index, slots, spec => providerOrigin(fe, spec));
}

/** `workDir`: where the objects of the project's libraries go. */
export async function runtimeLink(host: CliHost, tc: Toolchain, plan: Plan,
  fe: BackendInput, objects: readonly string[], workDir: string) {
  const index = plan.index;
  if (!index) {
    // Cargo built it. The archives of a toolchain have this done to them when they are packed
    const bytes = host.readFile(tc.liblith).slice(), file = host.join(workDir, "runtime.a"), own = linkUnwindTables(bytes, true) > 0;
    if (own) host.writeFile(file, bytes);
    return { tc: own ? { ...tc, liblith: file } : tc, links: plan.codegen.links, slots: plan.roots, members: undefined };
  }
  const refs = objectReferences(objects.map(file => host.readFile(file)));
  refs.undefined.push(...plan.anchors);
  const members = new Map<string, Set<number>>();
  const selected = linkShards(host, index, plan.roots, refs, members);
  // why each shard is in the program: a module that needs it, or the symbol or shard that pulled it in
  if (host.env("LITH_TIMING") === "1") host.stderr(`lith link shards: ${[...selected].map(([slot, reason]) => `${slot} (${reason})`).join(", ")}\n`);
  await ensureShards(host, index, selected);
  const files = shardFiles(host, index, selected, spec => providerOrigin(fe, spec));
  const libs: string[] = [];
  const own: string[] = [];
  let count = 0;
  for (const slot of selected.keys()) {
    const library = index.slots.get(slot)!.library;
    if (library === undefined) continue;
    for (const member of [...members.get(slot)!].sort((a, b) => a - b)) {
      const file = host.join(workDir, `library-${count}-${member}.o`);
      host.writeFile(file, library.object(member));
      own.push(file);
    }
    count++;
  }
  for (const slot of selected.keys()) libs.push(...index.slots.get(slot)!.nativeLibs);
  const links = linkRows(index.rows.filter(r => selected.has(r["shard"] as string)
    && (typeof r["m"] !== "string" || plan.modules.has(r["m"]))));
  const napiExports = plan.napi ? host.join(index.dir, "exports") : undefined;
  return { tc: { ...tc, providerArchives: [...own, ...files.slice(1)], systemLibs: libs, napiExports },
    links, slots: selected, members };
}
