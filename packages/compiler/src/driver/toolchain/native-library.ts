// @typelith/compiler/driver: a native module that a project brings along, as a static library built with Cargo. It is linked beside the shards of
// the toolchain. It holds the crate `lith` without the runtime, whose entries it calls, and its own copy of everything else, the Rust standard
// library included. Another library, or the runtime, may hold other builds of the same code, so only the entries that the manifest names keep
// their names: every other symbol the archive defines becomes private to it, as in a shared library with an export list.

import { Sha256 } from "../../hir/shared/hash.ts";
import type { DriverHost } from "../host.ts";
import { archiveIndex, archiveMembers, decodeSymbolIndex, encodeSymbolIndex, memberManifest, objectSymbols, renameSymbols,
  type ManifestRow, type SymbolIndex } from "./archive.ts";

export interface NativeLibrary {
  readonly file: string;
  readonly sha256: string;
  /** The rows of its modules and of what they link. */
  readonly rows: readonly ManifestRow[];
  /** The modules a program imports it by. */
  readonly provides: readonly string[];
  /** Its first `async` function starts a Tokio runtime with threads of its own. A patched Tokio is carried by the runtime of the program. */
  readonly ownTokio: boolean;
  /** The symbols of its objects under the names they are linked with. */
  readonly symbols: () => SymbolIndex;
  /** The object with this number in `symbols`. */
  readonly object: (member: number) => Uint8Array;
}

/** What an archive has to agree with. */
export interface LibraryAbi {
  readonly triple: string;
  readonly layoutHash: string;
  readonly version: string;
}

const RUSTC = /^rustc /;

function describeAbi(version: unknown, layout: unknown): string {
  return `Typelith ${String(version)} (ABI ${String(layout)})`;
}

/** Undefined for an archive with the runtime in it, which replaces the shards. */
export function readNativeLibrary(host: Pick<DriverHost, "readFile">, file: string, want: LibraryAbi): NativeLibrary | undefined {
  const bytes = host.readFile(file);
  const members = archiveMembers(bytes).filter(m => !archiveIndex(m));
  const rows = memberManifest(members, file);
  if (rows.some(row => row.k === "runtime")) return undefined;
  const builds = rows.filter(row => row.k === "library");
  if (builds.length === 0) throw new Error(`${file} is no native module: nothing in it was built with the crate typelith`);
  if (builds.length > 1) {
    throw new Error(`${file} holds ${builds.length} versions of the crate typelith: ${builds.map(row => describeAbi(row["version"], row["layoutHash"])).join(", ")}. `
      + "Its dependencies have to agree on one (cargo tree -d)");
  }
  const build = builds[0]!;
  if (build["triple"] !== want.triple) throw new Error(`${file} was built for ${String(build["triple"])}, the program is for ${want.triple}`);
  if (build["layoutHash"] !== want.layoutHash) {
    throw new Error(`${file} was built with ${describeAbi(build["version"], build["layoutHash"])}, this toolchain is ${describeAbi(want.version, want.layoutHash)}. `
      + `Build it again with the version of the crate typelith that belongs to this toolchain`);
  }
  const own: ManifestRow[] = [];
  const entries = new Set<string>();
  const provides = new Set<string>();
  const sources = new Set<unknown>();
  for (const row of rows) if (row.k === "module") { provides.add(row["m"] as string); sources.add(row["source"]); }
  for (const row of rows) {
    // What the crate can do, for a runtime; bodies to inline, which only the runtime's LLVM can be trusted to have written
    if (row.k === "feature" || row.k === "abi" || row.k === "inline" || row.k === "library") continue;
    own.push(row);
    if (row.k === "fn") entries.add(row["sym"] as string);
    const module = row["m"];
    if (row.k === "module" || typeof module !== "string") continue;
    if (!module.startsWith("lith:native:")) {
      throw new Error(`${file} exports ${module}, which belongs to the runtime. Depend on the crate typelith without the features of the runtime`);
    }
    if (!sources.has(module)) provides.add(module);
  }
  if (provides.size === 0) throw new Error(`${file} exports nothing: no #[lith::export] and no #[lith::class] is in it`);
  const sha256 = new Sha256().updateBytes(bytes).digestHex();
  // Ends in what no compiler gives a name; a demangler leaves out what follows the dot
  const suffix = ".lib" + sha256.slice(0, 12);
  let index: SymbolIndex | undefined;
  let privates: Set<string> | undefined;
  let linked: Uint8Array[] | undefined;
  const rename = (name: string): string | undefined => privates!.has(name) ? name + suffix : undefined;
  const symbols = (): SymbolIndex => {
    if (index !== undefined) return index;
    const found = members.map(m => ({ data: m.data, name: m.name, symbols: objectSymbols(m.data) }));
    for (const m of found) {
      if (bitcodeOnly(m.data)) throw new Error(`${file}(${m.name}) is LLVM bitcode, not machine code. Build it without -C linker-plugin-lto`);
    }
    const objects = found.filter(m => m.symbols.defined.length > 0);
    privates = new Set(objects.flatMap(m => m.symbols.defined));
    for (const name of entries) if (!privates.delete(name) && !privates.delete("_" + name)) throw new Error(`${file} lacks the entry ${name} that its manifest names`);
    linked = objects.map(m => m.data);
    index = decodeSymbolIndex(encodeSymbolIndex(objects.map(({ symbols: s }) => ({
      defined: [...new Set(s.defined.map(name => rename(name) ?? name))],
      undefined: [...new Set(s.undefined.map(name => rename(name) ?? name))],
    }))), file);
    return index;
  };
  const asynchronous = own.some(row => row.k === "fn" && (row["result"] as { kind: string }).kind === "async");
  return { file, sha256, rows: own, provides: [...provides].sort(), ownTokio: asynchronous && build["tokioHosted"] !== true, symbols,
    object: member => { symbols(); return renameSymbols(linked![member]!, rename); } };
}

/** A member with the magic of LLVM bitcode or of its wrapper. */
function bitcodeOnly(d: Uint8Array): boolean {
  return d.length >= 4 && ((d[0] === 0x42 && d[1] === 0x43 && d[2] === 0xc0 && d[3] === 0xde)
    || (d[0] === 0xde && d[1] === 0xc0 && d[2] === 0x17 && d[3] === 0x0b));
}

/** Refuses two libraries, or one and the runtime, that declare the same module: the entries of both would have the same names. */
export function checkDistinct(libraries: readonly NativeLibrary[], runtime: ReadonlySet<string>): void {
  const owners = new Map<string, string>();
  for (const library of libraries) {
    const names = new Set(library.provides);
    // Entries are named after the crate, whatever the module is called; `my-crate` and `my_crate` give the same names
    for (const row of library.rows) {
      if (typeof row["m"] === "string") names.add(row.k === "module" ? row["source"] as string : row["m"]);
      if (row.k === "fn") names.add(row["sym"] as string);
    }
    for (const name of names) {
      const other = runtime.has(name) ? "the toolchain" : owners.get(name);
      if (other !== undefined) throw new Error(`${library.file} and ${other} both have ${name}: two native modules need two names, and so do their crates`);
      owners.set(name, library.file);
    }
  }
}
