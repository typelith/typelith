// The licences of what a program links. The prefix's licenses.json (tools/build/licenses.mjs) names the packages behind
// each member of the runtime's shards; the link closure says which members this program takes.
import { makeDefKey, makeModuleKey, splitDefKey, splitModuleKey, type DefKey, type ModuleKey } from "../../hir/ids.ts";
import { formatLicenses, licenseProblems, packageLicenses, parseLicenses, readCatalog, type Catalog, type LicensedComponent } from "../../util/licenses.ts";
import { decodeSymbolIndex, type ShardIndex } from "../toolchain/archive.ts";
import { runtimeNeeds, usesNapi } from "../project/build-plan.ts";
import type { DriverHost } from "../host.ts";
import { extractMembers, objectReferences, type LinkRow } from "../project/prefix.ts";
import type { FrontendSuccessOutput } from "../../fe/session-types.ts";
import { PLATFORM_MODULE_TABLE, posixDirname } from "../../fe/spec/module-keys.ts";

/** Where `lith:process` thirdPartyNotices() reads the text: a row of the program's assets with a name that is no hash. */
export const LICENSES_URI = "asset://" + "6c6963656e736573".padEnd(64, "0");

type LicenseHost = DriverHost & { readonly stdRoot: string; readonly assetDirectory: (dir: string) => string[] };

export interface ProgramLicenses {
  readonly text: string;
  readonly problems: readonly string[];
}

/** Whether the program reads its notices itself: only then are they inside it. */
export function readsLicenses(fe: FrontendSuccessOutput): boolean {
  return fe.program.reachableDefs?.has(makeDefKey(makeModuleKey("lith", "process"), "thirdPartyNotices")) === true;
}

function catalogOf(host: DriverHost, dir: string): Catalog | undefined {
  const file = host.join(dir, "licenses.json");
  if (!host.exists(file)) return undefined;
  return readCatalog(new TextDecoder().decode(host.readFile(file)));
}

/** Notices beside an archive, in files LICENSES-<what>.txt. */
function noticesBeside(host: LicenseHost, archive: string): LicensedComponent[] {
  const dir = posixDirname(archive);
  return host.assetDirectory(dir).filter(f => /^LICENSES-.+\.txt$/.test(f)).sort()
    .flatMap(file => parseLicenses(new TextDecoder().decode(host.readFile(host.join(dir, file)))));
}

function shardComponents(catalog: Catalog, index: ShardIndex, members: ReadonlyMap<string, ReadonlySet<number>>): LicensedComponent[] {
  const packages = new Set<number>();
  for (const [slot, shard] of index.slots) {
    const rows = catalog.shards[slot];
    const linked = members.get(slot);
    if (linked === undefined || linked.size === 0 || shard.library !== undefined) continue;
    if (rows === undefined) throw new Error("licenses.json has no shard " + slot);
    for (const m of linked) for (const p of catalog.sets[rows[m]!]!) packages.add(p);
  }
  return [...packages].map(p => component(catalog, p));
}

function component(catalog: Catalog, n: number): LicensedComponent {
  const p = catalog.packages[n]!;
  return { name: p.name, version: p.version, texts: p.texts.map(t => catalog.texts[t]!) };
}

export interface LinkedProgram {
  readonly fe: FrontendSuccessOutput;
  readonly objects: readonly string[];
  readonly links: readonly LinkRow[];
  readonly archive: string;
  readonly index: ShardIndex | undefined;
  /** What runtimeLink took of each shard. */
  readonly members: ReadonlyMap<string, ReadonlySet<number>> | undefined;
  /** The prefix's directory for the target. */
  readonly prefixDir: string | undefined;
  readonly shared?: readonly { readonly notice: string | undefined }[];
}

/** The members a single archive (tools/build/liblith-cas.mjs archiveLicenses) gives the program, by its symbol index. */
function archiveComponents(host: LicenseHost, catalog: Catalog, symbols: string, p: LinkedProgram): LicensedComponent[] {
  const refs = objectReferences(p.objects.map(file => host.readFile(file)));
  refs.undefined.push(...p.links.flatMap(row => row.export ?? []));
  if (usesNapi(p.fe)) refs.undefined.push("LITH_NAPI_SYM_ANCHOR");
  const [members] = extractMembers([decodeSymbolIndex(host.readFile(symbols), symbols)], refs);
  const rows = catalog.shards["liblith"]!;
  return [...new Set([...members!].flatMap(m => catalog.sets[rows[m]!]!))].map(n => component(catalog, n));
}

export function programLicenses(host: LicenseHost, program: LinkedProgram): ProgramLicenses {
  const { fe, index, members, archive, prefixDir } = program;
  const out: LicensedComponent[] = [];
  const problems: string[] = [];
  const read = (path: string): string => new TextDecoder().decode(host.readFile(path));
  for (const lib of program.shared ?? []) if (lib.notice) out.push(...parseLicenses(read(lib.notice)));
  const beside = posixDirname(archive);
  const symbols = host.join(beside, "liblith.symbols.bin");
  // An archive with its own list: Android's, or one built for `--lib`
  const listed = index === undefined && host.exists(symbols) ? catalogOf(host, beside) : undefined;
  const dir = index?.dir ?? prefixDir;
  const catalog = listed ?? (dir === undefined ? undefined : catalogOf(host, dir));
  if (catalog === undefined) problems.push("the licences of the runtime are not known: " + (dir ?? "the toolchain") + " has no licenses.json");
  else if (index !== undefined && members !== undefined) {
    out.push(...shardComponents(catalog, index, members));
    for (const [slot, linked] of members) {
      if (linked.size === 0 || index.slots.get(slot)!.library === undefined) continue;
      const notices = noticesBeside(host, slot);
      if (notices.length === 0) problems.push("the licences of " + slot + " are not known: put them beside it as LICENSES-<name>.txt");
      out.push(...notices);
    }
  }
  else if (listed !== undefined) out.push(...archiveComponents(host, catalog, symbols, program));
  // An archive nothing is known of: at most the whole runtime
  else out.push(...catalog.packages.map((_, n) => component(catalog, n)));
  if (index === undefined && listed === undefined) {
    const own = noticesBeside(host, archive);
    if (own.length === 0) problems.push("the licences of what you added to " + archive + " are not known: put them beside it as LICENSES-<name>.txt");
    out.push(...own);
  }
  const reached = fe.program.reachableDefs;
  const executed: ReadonlySet<string> = fe.executedModules ?? runtimeNeeds(fe);
  const used = (key: ModuleKey, file: string) => ({
    file, uses: (name: string | undefined): boolean => name === undefined || reached === undefined || reached.has(makeDefKey(key, name)),
  });
  // The standard library is always loaded: what counts is what the program reaches of it
  const std = [...new Set(reached === undefined ? executed : [...reached].map(key => splitDefKey(key as DefKey).moduleKey))].flatMap(key => {
    const { pkg, relPath } = splitModuleKey(key as ModuleKey), path = pkg === "std" ? relPath : PLATFORM_MODULE_TABLE.get(key)?.stdRelPath;
    return path === undefined ? [] : [used(key as ModuleKey, host.join(host.stdRoot, path))];
  });
  const modules = [...fe.moduleFiles ?? []].filter(([key]) => executed.has(key)).map(([key, { file }]) => used(key, file));
  const bundled = [...new Set(fe.assets?.values())].map(file => ({ file, uses: (name: string | undefined): boolean => name === undefined }));
  const { components, undeclared } = packageLicenses({ exists: host.exists, readText: read, list: host.assetDirectory }, [...std, ...modules, ...bundled]);
  out.push(...components);
  problems.push(...licenseProblems(out, undeclared));
  return { text: formatLicenses(out), problems };
}

/** The assets of a program that reads its notices: `file` holds them. */
export function withLicenses(assets: ReadonlyMap<string, string> | undefined, file: string): ReadonlyMap<string, string> {
  return new Map([...assets ?? [], [LICENSES_URI, file]]);
}
