// archiveManifest parses each JSON row once. Only a checked V1
// reaches the emitter, including in worker contexts.
export type ParamRole = "arg" | "isolate" | "heap" | "birth" | "out";
export type EscapeMode = "capture" | "nocapture" | "returns";
export type OwnershipMode = "borrow" | "consume_linear" | "shared_retain";
interface AbiType {
  readonly kind: string;
  readonly pointee?: string;
  readonly managedType?: string;
}
export interface AbiParam extends AbiType {
  readonly name: string;
  readonly role: ParamRole;
  readonly escape?: EscapeMode;
  readonly ownership?: OwnershipMode;
}
export interface AbiReturn extends AbiType {
  readonly convention: "direct" | "status_out" | "value_exc_sentinel" | "nullable_ptr";
}
export interface AbiEntry {
  readonly alias: string;
  readonly symbol: string;
  readonly domain: "entries" | "jit";
  readonly managed: { readonly name: string; readonly module?: "runtime" | "jit" } | null;
  readonly params: readonly AbiParam[];
  readonly ret: AbiReturn;
}
export function projectionName(record: AbiRecord): string {
  return `__project$${record.name}`;
}
export interface AbiRecord {
  readonly m: string;
  readonly name: string;
  readonly projection: "object" | "class";
  readonly source?: string | undefined;
  readonly size: number;
  readonly align: number;
  readonly fields: readonly AbiRecordField[];
}
export interface AbiRecordField {
  readonly name: string;
  readonly kind: string;
  readonly offset: number;
  readonly align: number;
  readonly size: number;
  readonly optional: boolean;
  readonly ownership: OwnershipMode;
}
export interface AbiManifestV1 {
  readonly schemaVersion: 1;
  readonly layoutHash: string;
  readonly entries: readonly AbiEntry[];
  readonly records?: readonly AbiRecord[];
}
/**
 * The only validation and indexed result of AbiManifestV1: by entry name (`lithrt_*`, declaration) and by managed name (declaration name of `lith:internal:runtime`, call).
 */
export interface RtBindingTable {
  readonly pointerWidth: 32 | 64;
  readonly triple?: string | undefined;
  readonly bySymbol: ReadonlyMap<string, AbiEntry>;
  readonly byManaged: ReadonlyMap<string, AbiEntry>;
}

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
function chars(s: string, alphabet: string): boolean {
  if (typeof s !== "string" || !s.length) return false;
  for (let i = 0; i < s.length; i++) if (!alphabet.includes(s[i]!)) return false;
  return true;
}
function check(ok: boolean, at: string): void {
  if (!ok) throw new Error("invalid AbiManifestV1: " + at);
}
function keys(value: object, allowed: readonly string[], at: string): void {
  check(value !== null && typeof value === "object" && Object.keys(value).every(k => allowed.includes(k)), at);
}
const POINTEES = new Set(["ObjectHeader", "StringHeader", "BytesObject", "TableObject", "ValueArray", "NumberArray", "ClosureObject", "BigIntObject"]);
const POINTERS = new Set(["IsolatePtr", "HeapPtr", "ConstU8Ptr", "MutU8Ptr", "RawPtr", "ObjectPtr", "RecordOutPtr", "RefreshHookOpt", "IdleHookOpt"]);
function checkType(t: AbiType, projected: boolean, at: string): void {
  check(t.kind === "usize" || t.kind === "isize" || INT_TYPES.has(t.kind) || POINTERS.has(t.kind) || isPointerHandle(t.kind)
    || ["bool", "void", "Value", "f32", "f64", "ExternalBytesByVal"].includes(t.kind), at);
  check(t.kind === "ObjectPtr" ? POINTEES.has(t.pointee!) : t.pointee === undefined, at);
  if (projected || t.managedType !== undefined) check(typeof t.managedType === "string" && t.managedType.length > 0, at);
}

// Keep Rust names in the checked manifest for the formal boundary audit.
// Only project them when selecting a machine representation.
export function fixedInteger(kind: string, pointerWidth: 32 | 64): string {
  return kind === "usize" ? "u" + pointerWidth : kind === "isize" ? "i" + pointerWidth : kind;
}

export function loadAbiManifest(abi: AbiManifestV1, pointerWidth: 32 | 64 = 64): RtBindingTable {
  check(pointerWidth === 32 || pointerWidth === 64, "pointerWidth");
  keys(abi, ["schemaVersion", "layoutHash", "entries", "records"], "root");
  check(abi.schemaVersion === 1, "schemaVersion");
  check(chars(abi.layoutHash, DIGITS + "abcdef") && abi.layoutHash.length >= 16 && abi.layoutHash.length <= 64, "layoutHash");
  check(Array.isArray(abi.entries) && abi.entries.length > 0, "entries");
  check(abi.records === undefined || Array.isArray(abi.records), "records");
  const bySymbol = new Map<string, AbiEntry>();
  const byManaged = new Map<string, AbiEntry>();
  const aliases = new Set<string>();
  for (const e of abi.entries) {
    keys(e, ["symbol", "alias", "domain", "managed", "params", "ret"], "entry");
    const s = e.symbol;
    check(chars(s, LOWER + DIGITS + "_") && ["lithrt_", "lithprog_", "lithalloc_"].some(p => s.startsWith(p) && s.length > p.length)
      && !bySymbol.has(s), "symbol " + s);
    check(chars(e.alias, LOWER + UPPER + DIGITS) && UPPER.includes(e.alias[0]!) && e.alias.endsWith("Fn") && e.alias.length >= 3 && !aliases.has(e.alias), s + " alias");
    aliases.add(e.alias);
    check(e.domain === "entries" || e.domain === "jit", s + " domain");
    if (e.managed !== null) {
      keys(e.managed, ["name", "module"], s + " managed");
      const m = e.managed;
      check((m.module === undefined || m.module === "runtime" || m.module === "jit")
        && chars(m.name, LOWER + UPPER + DIGITS) && LOWER.includes(m.name[0]!) && !byManaged.has(m.name), s + " managed");
    }
    check(Array.isArray(e.params), s + " params");
    const names = new Set<string>();
    let outs = 0;
    for (const a of e.params) {
      keys(a, ["name", "kind", "pointee", "role", "escape", "ownership", "managedType"], s);
      check(typeof a.name === "string" && a.name.length > 0 && !names.has(a.name), s + " parameter");
      names.add(a.name);
      checkType(a, e.managed !== null && (a.role === "arg" || a.role === "out"), s);
      check(a.kind !== "void" && (a.role === "arg" || a.role === "out" ||
        (a.role === "isolate" && a.kind === "IsolatePtr") || (a.role === "heap" && a.kind === "HeapPtr") ||
        (a.role === "birth" && a.kind === "u32")), s + " role");
      if (a.role === "out") outs++;
      check(a.escape === undefined || ["capture", "nocapture", "returns"].includes(a.escape), s + " escape");
      const owner = a.ownership ?? "borrow";
      const linear = a.role === "arg" && (a.kind === "DetachedHandle" || a.kind === "OwnedIsolateRef");
      check(a.kind === "SharedBlockHandle" ? ["borrow", "consume_linear", "shared_retain"].includes(owner)
        : owner === (linear ? "consume_linear" : "borrow"), s + " ownership");
      check(a.kind !== "RecordOutPtr" || a.role === "out", s + " RecordOutPtr");
    }
    keys(e.ret, ["kind", "pointee", "convention", "managedType"], s + " ret");
    checkType(e.ret, e.managed !== null && outs === 0, s);
    const c = e.ret.convention, k = e.ret.kind;
    check(k !== "ExternalBytesByVal" && k !== "RecordOutPtr" && (c === "status_out"
      ? outs === 1 && k === "Status"
      : outs === 0 && (c === "direct" || (c === "value_exc_sentinel" && k === "Value") ||
        (c === "nullable_ptr" && (POINTERS.has(k) || isPointerHandle(k))))), s + " convention");
    if (e.managed !== null) byManaged.set(e.managed.name, e);
    bySymbol.set(s, e);
  }
  return { bySymbol, byManaged, pointerWidth };
}

/** The `declare` line; `lithrt_main` is exported by entry_ffi.rs outside abi_entries! (the process entry), the rest follow the table. */
export function rtDecl(rt: RtBindingTable | undefined, name: string, arch?: string): string {
  if (name === "lithrt_main") return "declare i32 @lithrt_main(i32, ptr, ptr, ptr)";
  const entry = rt?.bySymbol.get(name);
  if (entry === undefined) throw new Error(`no lithrt entry ${name} in AbiManifestV1${rt === undefined ? " (no entries table)" : ""}`);
  const { ret, params } = rtSignature(entry, arch, rt?.pointerWidth);
  return `declare ${ret} @${name}(${params.join(", ")})`;
}

export const INT_TYPES: ReadonlyMap<string, { readonly ll: string; readonly signed: boolean }> = new Map([
  ["u8", { ll: "i8", signed: false }], ["i8", { ll: "i8", signed: true }], ["u16", { ll: "i16", signed: false }],
  ["i16", { ll: "i16", signed: true }], ["u32", { ll: "i32", signed: false }], ["i32", { ll: "i32", signed: true }],
  ["i64", { ll: "i64", signed: true }],
  ["TypeId", { ll: "i32", signed: false }], ["u64", { ll: "i64", signed: false }],
  // PortId is `struct PortId(u64)` (lith-abi types.rs: low 32 bits slot, high 32 bits generation)
  ["PortId", { ll: "i64", signed: false }], ["Status", { ll: "i32", signed: true }],
]);

/** Handles that are not heap objects (addresses): LLVM type just `ptr` (llvmType), not in INT_TYPES; entering Value they are boxed as `ptr` in an 8-byte scalar box. */
export function isPointerHandle(type: string): boolean {
  return type === "DetachedHandle" || type === "OwnedIsolateRef" || type === "IsolateRefPtr" || type === "SharedBlockHandle";
}

function llvmType(type: string, result: boolean, pointerWidth: 32 | 64, arch?: string): string {
  if (isPointerHandle(type)) return "ptr";
  const integer = INT_TYPES.get(fixedInteger(type, pointerWidth));
  if (integer !== undefined) {
    if (integer.ll !== "i8" && integer.ll !== "i16") return integer.ll;
    const ext = integer.signed ? "signext" : "zeroext";
    return result ? ext + " " + integer.ll : integer.ll + " " + ext;
  }
  if (type === "bool") return result ? "zeroext i1" : "i1 zeroext";
  if (type === "void") return "void";
  if (type === "Value") return pointerWidth === 32 ? "i32" : "i64";
  if (type === "f64") return "double";
  if (type === "f32") return "float";
  if (POINTERS.has(type)) return "ptr";
  // repr(C) records larger than 16 bytes are passed indirectly on arm64 and on the stack on SysV x86-64.
  if (!result && type === "ExternalBytesByVal") {
    if (pointerWidth === 32) return "[4 x i32]";
    if (arch === "aarch64") return "ptr";
    if (arch === "x86_64") return "ptr byval([4 x i64]) align 8";
    throw new Error("target architecture required for by-value " + type);
  }
  throw new Error("unknown Rust ABI type: " + type);
}

export function rtSignature(entry: AbiEntry, arch?: string, pointerWidth: 32 | 64 = 64): { ret: string; params: string[] } {
  return { ret: llvmType(entry.ret.kind, true, pointerWidth, arch), params: entry.params.map(a => a.role === "out" ? "ptr" : llvmType(a.kind, false, pointerWidth, arch)) };
}
