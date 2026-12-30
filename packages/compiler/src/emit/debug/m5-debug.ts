// @typelith/compiler/emit debug metadata  (line tables plus one subprogram DIE per function
// (plus physical arguments, slots and source bindings for -g or inspect images). LineTablesOnly would emit no subprogram DIEs at all, so function
// names would be lost. One DICompileUnit per module unit, a DIFile for each source, one DISubprogram per emitted function (the
// TypeScript declaration path as its name), one DILocation per distinct (function, line, column).
//
// Columns: MIR `instSites` / `termSites` hold UTF-8 byte offsets into the module's source file. When `sourceBytes` is
// present (the normal compile path), `utf8OffsetToUtf16LineCol` converts each offset directly into 1-based UTF-16 code
// unit columns at compile time (BMP/CJK = 1 unit, non-BMP surrogate pairs = 2 units), so the runtime symbolizer
// (`crates/lith-runtime/src/symbolize`) never reads `.ts` source files from disk.
//
// Metadata ids start above UNIT_METADATA (m5-unit.ts: !0–!7). The file name is package-relative and the compile
// directory is the package name (or "."), never a host path (worktrees share the cache).

import { splitDefKey, splitModuleKey, type DefKey, type ModuleKey } from "../../hir/ids.ts";
import { utf8OffsetToUtf16LineCol } from "../../fe/diag.ts";
import { OFF_ARRAY_DATA, OFF_ARRAY_LENGTH, OFF_BYTES_DATA, OFF_BYTES_LENGTH, OFF_CLOSURE_CODE, OFF_CLOSURE_EXT, OFF_CLOSURE_SLOTS, OFF_SLOTS, OFF_STRING_LENGTH, OFF_TYPE_AND_FLAGS } from "../ir/m5-abi.gen.ts";
import type { DebugInline, MirBody } from "../../mir/ir/body.ts";
import { llStr } from "../ir/m5-mangle.ts";

// LLVM stores debug columns in 16 bits. Zero means the line is known
// but no representable column is available (for example generated data).
function debugColumn(column: number): number {
  return column <= 0xffff ? column : 0;
}

const FIRST_ID = 8;
const ID_CU = FIRST_ID;
const ID_FILE = FIRST_ID + 1;
const ID_TYPE = FIRST_ID + 2;
const ID_FLAG_VERSION = FIRST_ID + 3;
const ID_FLAG_DWARF = FIRST_ID + 4;
const ID_TYPES_EMPTY = FIRST_ID + 5;

/** `-1` (no recorded source position) falls back to the previous known one, then to the function's first line. */
export const NO_SITE = -1;

/** The source text of a module, for columns in lines that are not ASCII. */
export type SourceBytes = (moduleKey: string) => Uint8Array | undefined;

/** The file that functions are from and how to turn their byte offsets into lines and columns. */
interface DebugSource {
  readonly file: number;
  readonly starts: Uint32Array | undefined;
  readonly bytes: Uint8Array | undefined;
}

/** A physical parameter, including the hidden isolate and optional environment. */
export interface DebugParam {
  readonly name: string;
  readonly llvm: string;
  readonly type: string;
}

export class DebugInfo {
  private readonly types = new Map<string, number>();
  private retained = "";
  private readonly rows: string[] = [];
  private readonly locs = new Map<string, number>();
  private next = FIRST_ID + 6;
  private readonly fileText: string;

  private readonly files = new Map<string, number>();
  /** Of the functions added from here on; a module unit has one, a hot patch one for each module it takes from. */
  private current: DebugSource;
  /** The source of each subprogram and lexical block, by its metadata id. */
  private readonly scopes = new Map<number, DebugSource>();
  /** For the functions that were copied from other modules. */
  sources: SourceBytes | undefined;
  /** The subprograms of functions that were copied into others, by DefKey. */
  private readonly inlined = new Map<string, number>();
  private readonly foreignScopes = new Map<number, { file: number; starts: Uint32Array | undefined }>();

  constructor(moduleKey: string, lineStarts: Uint32Array | undefined, sourceBytes?: Uint8Array | undefined) {
    this.files.set(moduleKey, ID_FILE);
    this.current = { file: ID_FILE, starts: lineStarts, bytes: sourceBytes };
    const { pkg, relPath } = splitModuleKey(moduleKey as ModuleKey);
    this.fileText = `!DIFile(filename: ${llStr(relPath)}, directory: ${llStr(pkg === "" ? "." : pkg)})`;
  }

  private fileOf(moduleKey: string): number {
    let file = this.files.get(moduleKey);
    if (file === undefined) {
      const { pkg, relPath } = splitModuleKey(moduleKey as ModuleKey);
      file = this.node(`!DIFile(filename: ${llStr(relPath)}, directory: ${llStr(pkg || ".")})`);
      this.files.set(moduleKey, file);
    }
    return file;
  }

  /** The functions added after this call are from `moduleKey`. */
  from(moduleKey: string, starts: Uint32Array | undefined, bytes: Uint8Array | undefined): void {
    this.current = { file: this.fileOf(moduleKey), starts, bytes };
  }

  position(site: number, source = this.current): { line: number; col: number } {
    return source.starts === undefined || site < 0
      ? { line: 1, col: 1 }
      : utf8OffsetToUtf16LineCol(source.starts, source.bytes, site);
  }

  /** The 1-based line of a source position (1 when the module carries no line table). */
  lineOf(site: number): number {
    return this.position(site).line;
  }

  private node(text: string): number {
    const id = this.next++;
    this.rows.push(`!${id} = ${text}`);
    return id;
  }

  private tuple(ids: readonly number[]): number {
    return this.node(`!{${ids.map(id => "!" + id).join(", ")}}`);
  }

  /** Retained even if this unit never uses a particular heap representation.
   * Byte offsets are relative to the allocation prefix in m5-abi.gen.ts. */
  private abiTypes(): void {
    if (this.retained !== "") return;
    const scalar = (key: string, bits: number, encoding: string): number => {
      const id = this.node(`!DIBasicType(name: ${llStr(key)}, size: ${bits}, encoding: DW_ATE_${encoding})`);
      this.types.set(key, id);
      return id;
    };
    const record = (name: string, bytes: number, fields: readonly (readonly [string, number, number, number])[]): number => {
      const id = this.next++;
      const members = fields.map(([field, type, offset, size]) =>
        this.node(`!DIDerivedType(tag: DW_TAG_member, name: ${llStr(field)}, scope: !${id}, baseType: !${type}, size: ${size * 8}, offset: ${offset * 8})`));
      this.rows.push(`!${id} = distinct !DICompositeType(tag: DW_TAG_structure_type, name: ${llStr(name)}, size: ${bytes * 8}, elements: !${this.tuple(members)})`);
      this.types.set(name, id);
      return id;
    };
    scalar("i1", 8, "boolean");
    scalar("i32", 32, "signed");
    scalar("i64", 64, "signed");
    scalar("float", 32, "float");
    scalar("double", 64, "float");
    // Direct scalar bodies return { payload, i1 failed }. The second field
    // occupies a byte and the record rounds up to the payload alignment.
    for (const [type, bytes] of [["i1", 1], ["i32", 4], ["float", 4], ["i64", 8], ["double", 8]] as const) {
      record(`{ ${type}, i1 }`, 2 * bytes, [
        ["value", this.types.get(type)!, 0, bytes],
        ["failed", this.types.get("i1")!, bytes, 1],
      ]);
    }
    const u32 = scalar("u32", 32, "unsigned");
    const u64 = scalar("u64", 64, "unsigned");
    const value = record("Value", 8, [["bits", u64, 0, 8]]);
    const header = record("ObjectHeader", OFF_SLOTS, [["ref_count", u32, 0, 4], ["type_and_flags", u32, OFF_TYPE_AND_FLAGS, 4]]);
    const ptr = this.node("!DIDerivedType(tag: DW_TAG_pointer_type, baseType: null, size: 64)");
    const ref = this.node(`!DIDerivedType(tag: DW_TAG_pointer_type, baseType: !${header}, size: 64)`);
    this.types.set("ptr", ptr);
    this.types.set("ref", ref);
    const prefix = ["header", header, 0, OFF_SLOTS] as const;
    const string = record("StringHeader", OFF_STRING_LENGTH + 8, [prefix, ["length", u32, OFF_STRING_LENGTH, 4], ["hash", u32, OFF_STRING_LENGTH + 4, 4]]);
    const array = record("ArrayObject", OFF_ARRAY_DATA + 24, [prefix, ["length", u32, OFF_ARRAY_LENGTH, 4],
      ["capacity", u32, OFF_ARRAY_LENGTH + 4, 4], ["data", ptr, OFF_ARRAY_DATA, 8],
      ["storage", ref, OFF_ARRAY_DATA + 8, 8], ["ext", value, OFF_ARRAY_DATA + 16, 8]]);
    const dims = this.tuple([this.node("!DISubrange(count: 0)")]);
    const tail = this.node(`!DICompositeType(tag: DW_TAG_array_type, baseType: !${u64}, elements: !${dims})`);
    const slots = record("SlotObject", OFF_SLOTS, [prefix, ["slots", tail, OFF_SLOTS, 0]]);
    const closure = record("ClosureObject", OFF_CLOSURE_SLOTS, [prefix,
      ["code", ptr, OFF_CLOSURE_CODE, 8], ["ext", value, OFF_CLOSURE_EXT, 8], ["slots", tail, OFF_CLOSURE_SLOTS, 0]]);
    // Only the stable ABI prefix is described. BytesSource is Rust-private.
    const bytes = record("BytesObjectPrefix", OFF_BYTES_LENGTH + 8, [prefix,
      ["data", ptr, OFF_BYTES_DATA, 8], ["length", u64, OFF_BYTES_LENGTH, 8]]);
    this.types.set("closure", this.node(`!DIDerivedType(tag: DW_TAG_pointer_type, baseType: !${closure}, size: 64)`));
    // The linker concatenates per-unit .debug_names indexes. GDB rejects
    // these as a malformed single index. Let it index the variable DIEs.
    this.retained = `, nameTableKind: None, retainedTypes: !${this.tuple([value, header, string, array, slots, closure, bytes])}`;
  }

  signature(ret: string, params: readonly DebugParam[]): number {
    this.abiTypes();
    const types = this.tuple([this.types.get(ret)!, ...params.map(p => this.types.get(p.type)!)]);
    return this.node(`!DISubroutineType(types: !${types})`);
  }

  lexicalScope(scope: number, site: number, source: DebugInline): number {
    const outer = this.scopes.get(scope) ?? this.current;
    const file = this.fileOf(source.moduleKey);
    const starts = source.lineStarts;
    const { line, col } = file === outer.file ? this.position(site, outer) : starts && site >= 0
      ? utf8OffsetToUtf16LineCol(starts, undefined, site) : { line: 1, col: 1 };
    const block = this.node(`distinct !DILexicalBlock(scope: !${scope}, file: !${file}, line: ${line}, column: ${debugColumn(col)})`);
    if (file !== outer.file) this.foreignScopes.set(block, { file, starts });
    this.scopes.set(block, outer);
    return block;
  }

  variable(scope: number, site: number, name: string, type: string, arg = 0): number {
    const index = arg === 0 ? "" : `, arg: ${arg}`;
    const source = this.foreignScopes.get(scope);
    const outer = this.scopes.get(scope) ?? this.current;
    const line = !source ? this.position(site, outer).line : source.starts && site >= 0
      ? utf8OffsetToUtf16LineCol(source.starts, undefined, site).line : 1;
    return this.node(`distinct !DILocalVariable(name: ${llStr(name)}${index}, scope: !${scope}, file: !${source?.file ?? outer.file}, line: ${line}, type: !${this.types.get(type)!})`);
  }

  /** A DISubprogram for a function: the declaration path of its DefKey is the TypeScript name. Returns its metadata id.
   *  A function that makes an error for its caller is artificial: `stack` leaves it out (lith-runtime symbolize). */
  subprogram(defKey: string, linkage: string, line: number, signature = ID_TYPE, makesErrors = false): number {
    const id = this.next++;
    const name = splitDefKey(defKey as DefKey).declPath;
    this.scopes.set(id, this.current);
    const file = this.current.file;
    // Under FullDebug with retained ABI types (-g / --inspect), omit non-demangleable `lithfn_*` linkageName so C11 LLDB/GDB index DW_AT_name directly.
    const linkAttr = this.retained !== "" ? "" : `linkageName: ${llStr(linkage)}, `;
    this.rows.push(`!${id} = distinct !DISubprogram(name: ${llStr(name)}, ${linkAttr}scope: !${file}, file: !${file}, line: ${line}, type: !${signature}, scopeLine: ${line}, ${makesErrors ? "flags: DIFlagArtificial, " : ""}spFlags: DISPFlagDefinition | DISPFlagOptimized, unit: !${ID_CU})`);
    return id;
  }

  /** The DILocation id for a source position inside a subprogram (1-based UTF-16 code unit column). */
  location(scope: number, site: number, inlinedAt = 0): number {
    const { line, col } = this.position(site, this.scopes.get(scope) ?? this.current);
    const key = `${scope}:${line}:${col}:${inlinedAt}`;
    const hit = this.locs.get(key);
    if (hit !== undefined) return hit;
    const id = this.next++;
    this.rows.push(`!${id} = !DILocation(line: ${line}, column: ${debugColumn(col)}, scope: !${scope}${inlinedAt === 0 ? "" : `, inlinedAt: !${inlinedAt}`})`);
    this.locs.set(key, id);
    return id;
  }

  /** The DILocation id of a site of `body`. An instruction that m3-inline copied is in the scope of its own function, inlined at the call. */
  placeOf(scope: number, body: MirBody, site: number): number {
    const inlined = body.inlinedSite(site);
    if (inlined === undefined) return this.location(scope, site);
    const { defKey, module, site: call } = inlined.call;
    const outer = this.placeOf(scope, body, call);
    let callee = this.inlined.get(defKey);
    if (callee === undefined) {
      const current = this.current;
      this.from(module.moduleKey, module.lineStarts, this.sources?.(module.moduleKey));
      callee = this.node(`distinct !DISubprogram(name: ${llStr(splitDefKey(defKey as DefKey).declPath)}, scope: !${this.current.file}, file: !${this.current.file}, type: !${ID_TYPE}, spFlags: DISPFlagDefinition | DISPFlagOptimized, unit: !${ID_CU})`);
      this.scopes.set(callee, this.current);
      this.inlined.set(defKey, callee);
      this.current = current;
    }
    return this.location(callee, inlined.at, outer);
  }

  /** Module-level named metadata plus every row allocated so far (appended after UNIT_METADATA). */
  text(): string {
    return [
      `!llvm.dbg.cu = !{!${ID_CU}}`,
      `!llvm.module.flags = !{!${ID_FLAG_VERSION}, !${ID_FLAG_DWARF}}`,
      `!${ID_CU} = distinct !DICompileUnit(language: DW_LANG_C11, file: !${ID_FILE}, producer: "lith", isOptimized: true, runtimeVersion: 0, emissionKind: FullDebug${this.retained})`,
      `!${ID_FILE} = ${this.fileText}`,
      `!${ID_TYPE} = !DISubroutineType(types: !${ID_TYPES_EMPTY})`,
      `!${ID_FLAG_VERSION} = !{i32 2, !"Debug Info Version", i32 3}`,
      `!${ID_FLAG_DWARF} = !{i32 2, !"Dwarf Version", i32 5}`,
      `!${ID_TYPES_EMPTY} = !{}`,
      ...this.rows,
    ].join("\n");
  }
}

/** The `!dbg` attachment for a call line, or the line unchanged when it is not a call. Every call of a function that has a
 * DISubprogram carries a location: return addresses are what the runtime symbolises. */
export function withLocation(line: string, loc: number): string {
  const t = line.trimStart();
  const body = t.startsWith("%") ? t.slice(t.indexOf(" = ") + 3) : t;
  const isCall = body.startsWith("call ") || body.startsWith("tail call ") || body.startsWith("musttail call ");
  return isCall ? `${line}, !dbg !${loc}` : line;
}
