// Lower only reachable types. WinRT slots start after IInspectable,
// classic COM slots after the entire IUnknown-derived chain. Win32Metadata does not record
// coclass interfaces, so a CLSID root selects IName or an explicit Name=IInterface.
// Keep ABI details (PIIDs, layouts, threading, optional handles) in the dispatch table.
import { isIdent, Unsupported, projection, skipUnsupported, type Projection, type IrType, canDeclareMember, memberId, tableRows, type IrParam, ScopeNamer } from "../ir.ts";
import { E, FD, fullName, MD, PARAM, TD, type Attribute, type Method, type SigType, type TypeDef, type Winmd } from "./winmd-read.ts";
import { supportsX64 } from "./win32-data.ts";
import { layoutOf } from "./winmd-layout.ts";
import { guidFromParts, iidOfSignature } from "./winrt-iid.ts";

/** How the WinRT Transport passes a value through the ABI (a vtable call's parameter / result / field). */
export type Abi = IrType;

/** How the Transport performs a method id. Slots count IUnknown (3) + IInspectable (3) first. */
export interface WinRtMember {
  /** activate: RoActivateInstance(class); factory / static: a method of the class's activation factory, QueryInterface'd
   *  to `iid`; instance: a method of the object's interface `iid`; vector-replace / map-replace: get the collection by
   *  the getter at `slot` of `iid`, then IVector.ReplaceAll / IMap.Clear + Insert on `collection`; cocreate (Win32 COM):
   *  CoCreateInstance(CLSID `class`, `iid`). */
  readonly kind: "activate" | "factory" | "static" | "instance" | "vector-replace" | "map-replace" | "cocreate";
  readonly class: string;
  readonly iid: string;
  readonly slot: number;
  readonly params: readonly Abi[];
  readonly result: Abi;
  /** Runs on the STA queue ([Threading(STA)]). */
  readonly sta?: true;
  readonly collection?: string;
  /** [SupportedOSPlatform] of a Win32 COM member (informative). */
  readonly os?: string;
}
export interface StructLayout { readonly winrt: string; readonly size: number; readonly align: number; readonly fields: ReadonlyArray<{ readonly name: string; readonly offset: number; readonly abi: Abi }> }
export interface EnumInfo { readonly winrt: string; readonly underlying: "i32" | "u32"; readonly values: readonly number[] }

export interface WinRtLowered extends Projection {
  readonly members: Readonly<Record<string, WinRtMember>>;
  readonly structs: Readonly<Record<string, StructLayout>>;
  readonly enums: Readonly<Record<string, EnumInfo>>;
  /** The IR names of the roots (a root may be named by its WinRT full name). */
  readonly roots: readonly string[];
}

/** Well-known parameterized interfaces / delegates of Windows.Foundation(.Collections), by PIID (when the metadata given does not define them). */
export const FOUNDATION_PIIDS: Readonly<Record<string, string>> = {
  "Windows.Foundation.IAsyncOperation`1": "{9fc2b0bb-e446-44e2-aa61-9cab8f636af2}",
  "Windows.Foundation.AsyncOperationCompletedHandler`1": "{fcdcf02c-e5d8-4478-915a-4d90b74b83a5}",
  "Windows.Foundation.IAsyncOperationWithProgress`2": "{b5d036d7-e297-498f-ba60-0289e76e23dd}",
  "Windows.Foundation.AsyncOperationWithProgressCompletedHandler`2": "{e85df41d-6aa7-46e3-a8e2-f009d840c627}",
  "Windows.Foundation.IAsyncActionWithProgress`1": "{1f6db258-e803-48a1-9546-eb7353398884}",
  "Windows.Foundation.AsyncActionWithProgressCompletedHandler`1": "{9c029f91-cc84-44fd-ac26-0a6c4e555281}",
  "Windows.Foundation.IReference`1": "{61c17706-2d65-11e0-9ae8-d48564015472}",
  "Windows.Foundation.TypedEventHandler`2": "{9de1c534-6ae1-11e0-84e1-18a905bcc53f}",
  "Windows.Foundation.EventHandler`1": "{9de1c535-6ae1-11e0-84e1-18a905bcc53f}",
  "Windows.Foundation.Collections.IVector`1": "{913337e9-11a1-4345-a3a2-4e7f956e222d}",
  "Windows.Foundation.Collections.IVectorView`1": "{bbe1fa4c-b0e3-4583-baef-1f1b2e483e56}",
  "Windows.Foundation.Collections.IIterable`1": "{faa585ea-6214-4217-afda-7f46de5869b3}",
  "Windows.Foundation.Collections.IIterator`1": "{6a79e863-4300-459a-9966-cbb660cde8bf}",
  "Windows.Foundation.Collections.IMap`2": "{3c2925fe-8519-45c1-aa79-197b6718c1c1}",
  "Windows.Foundation.Collections.IMapView`2": "{e480ce40-a338-4ada-adcf-272272e48cb9}",
  "Windows.Foundation.Collections.IKeyValuePair`2": "{02b51929-c1c4-4a7e-8940-0312b5c18500}",
};
const FOUNDATION_IIDS: Readonly<Record<string, string>> = {
  "Windows.Foundation.IAsyncAction": "{5a648006-843a-4da9-865b-9d26e5dfad7b}",
  "Windows.Foundation.AsyncActionCompletedHandler": "{a4ed5c81-76c9-40bd-8be6-b1d90fb20ae7}",
};

const META = "Windows.Foundation.Metadata.";
const PRIM: ReadonlyMap<number, readonly [IrType, string, string, number]> = new Map<number, readonly [IrType, string, string, number]>([ // ir, abi, signature, size
  [E.BOOLEAN, ["bool", "bool", "b1", 1]], [E.CHAR, ["u16", "char16", "c2", 2]], [E.I1, ["i8", "i8", "i1", 1]], [E.U1, ["u8", "u8", "u1", 1]],
  [E.I2, ["i16", "i16", "i2", 2]], [E.U2, ["u16", "u16", "u2", 2]], [E.I4, ["i32", "i32", "i4", 4]], [E.U4, ["u32", "u32", "u4", 4]],
  [E.I8, ["i64", "i64", "i8", 8]], [E.U8, ["u64", "u64", "u8", 8]], [E.R4, ["f32", "f32", "f4", 4]], [E.R8, ["f64", "f64", "f8", 8]],
  [E.STRING, ["string", "hstring", "string", 8]],
]);

const TOKEN = "Windows.Foundation.EventRegistrationToken", TOKEN_NAME = "EventRegistrationToken";
/** A `System.Type` attribute argument: the type's full name (an assembly-qualified spelling loses its assembly). */
const typeName = (s: string): string => { const i = s.indexOf(","); return (i < 0 ? s : s.slice(0, i)).trim(); };

/** A type resolved to full names, generic arguments substituted. */
type RT =
  | { readonly k: "prim"; readonly e: number }
  | { readonly k: "def"; readonly full: string; readonly args: readonly RT[] }
  | { readonly k: "szarray"; readonly of: RT }
  | { readonly k: "byref"; readonly of: RT }
  | { readonly k: "ptr"; readonly of: RT };

interface Entry { readonly md: Winmd; readonly def: TypeDef }
interface Lowered { readonly ir: IrType; readonly abi: Abi; readonly size: number; readonly align: number }
type Category = "enum" | "struct" | "delegate" | "interface" | "class" | "attribute";

export const camel = (s: string): string => s === "" ? s : s[0]!.toLowerCase() + s.slice(1);
const pascal = (s: string): string => s === "" ? s : s[0]!.toUpperCase() + s.slice(1);
const arity = (name: string): string => { const i = name.indexOf("`"); return i < 0 ? name : name.slice(0, i); };
/** An attribute by its full name, or by its short name in any namespace (Win32Metadata's `Windows.Win32.Foundation.Metadata.*`). */
const attr = (attrs: readonly Attribute[], name: string) => attrs.find(a => a.type === META + name || a.type === name || a.type.endsWith("." + name));
const isUnknown = (full: string): boolean => full === "Windows.Win32.System.Com.IUnknown";
/** A callback / sink interface (implementing a COM interface in TypeScript is not projected). */
const SINK = /(Events|Sink|Callback|Handler|Filter)$/;

export function lowerWinmd(files: readonly Winmd[], roots: readonly string[], module: string,
  casts: ReadonlyMap<string, readonly string[]> = new Map()): WinRtLowered {
  const unusedCasts = new Set(casts.keys());
  const universe = new Map<string, Entry>();
  for (const md of files) for (const def of md.types) {
    const full = def.namespace === "" ? def.name : `${def.namespace}.${def.name}`;
    // nested types share bare names (`_Anonymous_e__Union`), so a name does not find one; of an x86 / 64-bit pair, the latter
    if (def.name === "<Module>" || universe.has(full) || md.nested.has(def.row) || !supportsX64(def)) continue;
    universe.set(full, { md, def });
  }
  // IR names: the type's own name, or its namespace-qualified spelling where two namespaces share it
  const shortCount = new Map<string, number>();
  for (const [, e] of universe) { const s = arity(e.def.name); shortCount.set(s, (shortCount.get(s) ?? 0) + 1); }
  const reserved = new Set([TOKEN_NAME]);
  const irName = (full: string): string => {
    const e = universe.get(full)!;
    const s = arity(e.def.name);
    if (shortCount.get(s) === 1 && isIdent(s) && !s.endsWith("Batch") && !reserved.has(s)) return s;
    return arity(full).replace(/\./g, "_");
  };

  const skipped: string[] = [];
  const decls: unknown[] = [];
  const members: Record<string, WinRtMember> = {};
  const structs: Record<string, StructLayout> = {};
  const enums: Record<string, EnumInfo> = {};
  const done = new Map<string, string | undefined>(); // full name → refusal reason (undefined: lowered)
  const coclassIfaces = new Map<string, string>();
  const memberFilter = new Map<string, Set<string>>(); // a CLSID's full name → its COM interface's (the `Name=IInterface` roots)

  const resolve = (md: Winmd, t: SigType, args: readonly RT[]): RT => {
    switch (t.k) {
      case "prim": return t;
      case "named":
        if (t.table === "spec") return resolve(md, md.typeSpecs[t.row - 1]!, args);
        if (t.table === "def" ? md.nested.has(t.row) : md.typeRefs[t.row - 1]?.scope !== undefined)
          throw new Unsupported(`the nested type ${fullName(md, t.table, t.row)} is not projected`);
        return { k: "def", full: fullName(md, t.table, t.row), args: [] };
      case "generic": return { k: "def", full: fullName(md, t.table, t.row), args: t.args.map(a => resolve(md, a, args)) };
      case "var": {
        if (t.method) throw new Unsupported("generic methods are not WinRT");
        const a = args[t.n];
        if (a === undefined) throw new Unsupported(`generic parameter !${t.n} without an argument`);
        return a;
      }
      case "szarray": return { k: "szarray", of: resolve(md, t.of, args) };
      case "byref": return { k: "byref", of: resolve(md, t.of, args) };
      case "ptr": return { k: "ptr", of: resolve(md, t.of, args) };
      case "array": throw new Unsupported("fixed-size arrays are not WinRT");
      case "other": throw new Unsupported(`element type 0x${t.e.toString(16)}`);
    }
  };
  const entry = (full: string): Entry => {
    const e = universe.get(full);
    if (e === undefined) throw new Unsupported(`${full} is in metadata that was not given (add its .winmd)`);
    return e;
  };
  const category = (e: Entry): Category => {
    if ((e.def.flags & TD.INTERFACE) !== 0) return "interface";
    const base = e.def.extends === undefined ? "" : (() => { const b = resolve(e.md, e.def.extends!, []); return b.k === "def" ? b.full : ""; })();
    if (base === "System.Enum") return "enum";
    if (base === "System.ValueType") return "struct";
    if (base === "System.MulticastDelegate") return "delegate";
    if (base === "System.Attribute") return "attribute";
    return "class";
  };
  const guidOf = (full: string): string => {
    const e = universe.get(full);
    const g = e === undefined ? undefined : attr(e.def.attrs, "GuidAttribute");
    if (g !== undefined) {
      const a = g.args as number[];
      return guidFromParts(a[0]!, a[1]!, a[2]!, a.slice(3, 11));
    }
    const known = FOUNDATION_PIIDS[full] ?? FOUNDATION_IIDS[full];
    if (known !== undefined) return known;
    if (e === undefined) throw new Unsupported(`${full} is in metadata that was not given (add its .winmd)`);
    throw new Unsupported(`${full} has no [Guid]`);
  };
  /** The default interface of a runtime class (its `rc(…)` signature names it). */
  const defaultInterface = (e: Entry): RT => {
    const d = e.def.interfaces.find(i => attr(i.attrs, "DefaultAttribute") !== undefined);
    if (d === undefined) throw new Unsupported(`${e.def.namespace}.${e.def.name} has no [Default] interface`);
    return resolve(e.md, d.type, []);
  };
  /** The WinRT type signature of `t` (winrt-iid.ts). */
  const signature = (t: RT): string => {
    if (t.k === "prim") {
      if (t.e === E.OBJECT) return "cinterface(IInspectable)";
      const p = PRIM.get(t.e);
      if (p === undefined) throw new Unsupported(`element type 0x${t.e.toString(16)} has no WinRT signature`);
      return p[2];
    }
    if (t.k !== "def") throw new Unsupported("an array has no WinRT type signature");
    if (t.full === "System.Guid") return "g16";
    if (t.full === "System.Object") return "cinterface(IInspectable)";
    if (t.args.length > 0) return `pinterface(${guidOf(t.full)};${t.args.map(signature).join(";")})`;
    if (FOUNDATION_IIDS[t.full] !== undefined && !universe.has(t.full)) return FOUNDATION_IIDS[t.full]!;
    const e = entry(t.full);
    switch (category(e)) {
      case "enum": return `enum(${t.full};${underlying(e) === "u32" ? "u4" : "i4"})`;
      case "struct": return `struct(${t.full};${e.def.fields.filter(f => (f.flags & FD.STATIC) === 0).map(f => signature(resolve(e.md, f.type, []))).join(";")})`;
      case "delegate": return `delegate(${guidOf(t.full)})`;
      case "interface": return guidOf(t.full);
      case "class": return `rc(${t.full};${signature(defaultInterface(e))})`;
      case "attribute": throw new Unsupported(`${t.full} is an attribute`);
    }
  };
  const iidOf = (t: RT): string => {
    if (t.k !== "def") throw new Unsupported("not an interface");
    return t.args.length > 0 ? iidOfSignature(signature(t)) : guidOf(t.full);
  };
  const underlying = (e: Entry): "i32" | "u32" => {
    const v = e.def.fields.find(f => (f.flags & FD.STATIC) === 0);
    return v !== undefined && v.type.k === "prim" && v.type.e === E.U4 ? "u32" : "i32";
  };

  /** A value type or reference (not a callback, not a result-only shape). */
  const value = (t: RT, at: string, stringMap = false): Lowered => {
    if (stringMap) {
      // A WinRT property set implements IMap<String, Object>. Keep the actual
      // map/pair IIDs and query each boxed value for IReference<String>.
      if (t.k !== "def") throw new Unsupported("StringMap requires a property set");
      const e = entry(t.full);
      const map = e.def.interfaces.map(i => resolve(e.md, i.type, [])).find(i =>
        i.k === "def" && arity(i.full) === "Windows.Foundation.Collections.IMap");
      if (map?.k !== "def" || signature(map.args[0]!) !== "string" || signature(map.args[1]!) !== "cinterface(IInspectable)")
        throw new Unsupported("StringMap requires IMap<String, Object>");
      t = map;
    }
    if (t.k === "prim") {
      if (t.e === E.OBJECT) throw new Unsupported("Object (IInspectable) has no static type to project");
      const p = PRIM.get(t.e);
      if (p === undefined) throw new Unsupported(`element type 0x${t.e.toString(16)}`);
      return { ir: p[0], abi: p[1], size: p[3], align: p[3] };
    }
    if (t.k === "byref") throw new Unsupported("out-parameters are not projected");
    if (t.k === "ptr") throw new Unsupported("a pointer is not projected here (only a COM method's [In] T* / [Out] T* / [NativeArrayInfo] array)");
    if (t.k === "szarray") {
      const of = value(t.of, at);
      return { ir: { array: of.ir }, abi: { array: of.abi }, size: 16, align: 8 };
    }
    if (t.full === "System.Guid") return { ir: "string", abi: "guid", size: 16, align: 4 };
    if (t.full === "System.Object") throw new Unsupported("Object (IInspectable) has no static type to project");
    if (t.full === TOKEN) return { ir: { ref: TOKEN_NAME }, abi: { struct: TOKEN_NAME }, size: 8, align: 8 };
    if (t.args.length > 0) {
      const base = arity(t.full);
      const of = (i: number): Lowered => value(t.args[i]!, at);
      switch (base) {
        case "Windows.Foundation.Collections.IVector": case "Windows.Foundation.Collections.IVectorView": case "Windows.Foundation.Collections.IIterable": {
          const shape = base.endsWith("IVector") ? "vector" : base.endsWith("IVectorView") ? "vectorView" : "iterable";
          const e = of(0);
          return { ir: { array: e.ir }, abi: { [shape]: iidOf(t), of: e.abi }, size: 8, align: 8 };
        }
        case "Windows.Foundation.Collections.IMap": case "Windows.Foundation.Collections.IMapView": {
          const k = of(0), v = stringMap
            ? value({ k: "def", full: "Windows.Foundation.IReference`1", args: [{ k: "prim", e: E.STRING }] }, at)
            : of(1);
          if (k.ir === "f32" || k.ir === "f64" || (typeof k.ir !== "string")) throw new Unsupported("a map key that is not a string / integer has no TypeScript map key");
          // `pairs`: IIterable<IKeyValuePair<K, V>>, which the Transport enumerates a map result through (First / MoveNext)
          const pairs = iidOfSignature(`pinterface(${FOUNDATION_PIIDS["Windows.Foundation.Collections.IIterable`1"]};pinterface(${FOUNDATION_PIIDS["Windows.Foundation.Collections.IKeyValuePair`2"]};${t.args.map(signature).join(";")}))`);
          return { ir: { map: [k.ir, v.ir] }, abi: { [base.endsWith("IMap") ? "map" : "mapView"]: iidOf(t), key: k.abi, value: v.abi, pairs }, size: 8, align: 8 };
        }
        case "Windows.Foundation.IReference": {
          const v = of(0);
          return { ir: { opt: v.ir }, abi: { reference: iidOf(t), of: v.abi }, size: 8, align: 8 };
        }
        default:
          if (base.startsWith("Windows.Foundation.IAsync")) throw new Unsupported(`${base} is projected only as a method's result`);
          throw new Unsupported(`the parameterized interface ${base} is not projected (only IVector / IVectorView / IIterable / IMap / IMapView / IReference / the IAsync* results)`);
      }
    }
    const e = entry(t.full);
    const name = irName(t.full);
    if (category(e) === "struct" && attr(e.def.attrs, "NativeTypedefAttribute") !== undefined) return nativeTypedef(e, t.full);
    switch (category(e)) {
      case "enum": {
        need(t.full, at);
        if (attr(e.def.attrs, "System.FlagsAttribute") !== undefined) return { ir: "u32", abi: "u32", size: 4, align: 4 };
        return { ir: { ref: name }, abi: { enum: name }, size: 4, align: 4 };
      }
      case "struct": {
        need(t.full, at);
        const s = structs[name]!;
        return { ir: { ref: name }, abi: { struct: name }, size: s.size, align: s.align };
      }
      case "interface": case "class": {
        if (category(e) === "class" && win32(e)) throw new Unsupported(`${t.full} is a Win32 class (a CLSID or the Apis functions), not a type of values`);
        const iid = category(e) === "class" ? iidOf(defaultInterface(e)) : guidOf(t.full);
        need(t.full, at);
        return { ir: { ref: name }, abi: { object: iid, type: t.full }, size: 8, align: 8 };
      }
      case "delegate": throw new Unsupported(`the delegate ${t.full} is projected only as a parameter (a callback)`);
      case "attribute": throw new Unsupported(`${t.full} is an attribute`);
    }
  };
  const win32 = (e: Entry): boolean => (e.def.flags & TD.WINDOWS_RUNTIME) === 0;
  /** A Win32Metadata [NativeTypedef] (a struct of one `Value` field) as the value it stands for. */
  const nativeTypedef = (e: Entry, full: string): Lowered => {
    const short = e.def.name;
    if (short === "BOOL") return { ir: "bool", abi: "bool32", size: 4, align: 4 };
    if (short === "PWSTR" || short === "PCWSTR") return { ir: "string", abi: "pwstr", size: 8, align: 8 };
    if (short === "BSTR") throw new Unsupported("BSTR (SysAllocString ownership) is not projected");
    if (short === "HRESULT") return { ir: "i32", abi: "i32", size: 4, align: 4 };
    const v = e.def.fields.find(f => (f.flags & FD.STATIC) === 0);
    const r = v === undefined ? undefined : resolve(e.md, v.type, []);
    if (r !== undefined && (r.k === "ptr" || (r.k === "prim" && (r.e === E.I || r.e === E.U)))) return { ir: "u64", abi: "u64", size: 8, align: 8 };
    if (r !== undefined && r.k === "prim" && PRIM.has(r.e) && r.e !== E.STRING && r.e !== E.BOOLEAN && r.e !== E.CHAR) {
      const p = PRIM.get(r.e)!;
      return { ir: p[0], abi: p[1], size: p[3], align: p[3] };
    }
    throw new Unsupported(`the native typedef ${full} is not an integer or a pointer`);
  };
  /** The vtable slot of a COM interface's first method: IUnknown's 3 plus its ancestors' methods. */
  const comBase = (full: string, depth = 0): number => {
    if (isUnknown(full)) return 0;
    const e = entry(full);
    if (depth > 32 || e.def.interfaces.length !== 1) {
      if (e.def.interfaces.length === 0) throw new Unsupported(`${full} does not derive from IUnknown`);
      throw new Unsupported(`${full} derives from ${e.def.interfaces.length} interfaces (a COM vtable has one base)`);
    }
    const b = resolve(e.md, e.def.interfaces[0]!.type, []);
    if (b.k !== "def") throw new Unsupported(`${full}: a bad base interface`);
    if (isUnknown(b.full)) return 3;
    return comBase(b.full, depth + 1) + entry(b.full).def.methods.length;
  };
  /** A COM method: its IR shape and ABI (the last [Out] T* is the result). */
  const comMethod = (md: Winmd, m: Method, at: string): { params: IrParam[]; returns: IrType; abiParams: Abi[]; result: Abi } => {
    const ret = m.sig.ret === undefined ? undefined : resolve(md, m.sig.ret, []);
    if (ret === undefined || ret.k !== "def" || ret.full !== "Windows.Win32.Foundation.HRESULT")
      throw new Unsupported("a COM method that does not return HRESULT is not projected");
    const names = paramNames(m);
    const rows = m.sig.params.map((_, i) => m.params.find(x => x.seq === i + 1));
    const counts = new Set<number>();
    for (const row of rows) {
      const n = row === undefined ? undefined : attr(row.attrs, "NativeArrayInfoAttribute")?.named["CountParamIndex"];
      if (typeof n === "number") counts.add(n);
    }
    const params: IrParam[] = [];
    const abiParams: Abi[] = [];
    let returns: IrType = "void", result: Abi = "void";
    m.sig.params.forEach((p, i) => {
      if (counts.has(i)) return; // the count of the [NativeArrayInfo] array after it
      const row = rows[i];
      const flags = row?.flags ?? 0;
      const optional = (flags & PARAM.OPTIONAL) !== 0;
      const r = resolve(md, p, []);
      if ((flags & PARAM.OUT) !== 0) {
        if ((flags & PARAM.IN) !== 0) throw new Unsupported(`${names[i]} is [In, Out] (its value goes in too, and only a result comes out)`);
        if (i !== m.sig.params.length - 1) throw new Unsupported(`the out-parameter ${names[i]} is not the last (only the last [Out] T* is the result)`);
        if (r.k !== "ptr") throw new Unsupported(`the out-parameter ${names[i]} is not a pointer`);
        if (optional) throw new Unsupported(`the out-parameter ${names[i]} is [Optional]`);
        const o = r.of;
        if (o.k === "ptr") throw new Unsupported(`${names[i]} is void** / T** (an interface chosen by a riid argument is not projected)`);
        if (o.k === "prim" && o.e === E.VOID) throw new Unsupported(`${names[i]} is void* (untyped memory)`);
        const v = comIn(o, names[i]!, at);
        returns = v.ir;
        // a `PCWSTR*` result stays the callee's: copied, never freed as a `PWSTR*` one is
        result = o.k === "def" && o.full.endsWith(".PCWSTR") ? "pcwstr" : v.abi;
        return;
      }
      const count = row === undefined ? undefined : attr(row.attrs, "NativeArrayInfoAttribute")?.named["CountParamIndex"];
      if (typeof count === "number") {
        const c = m.sig.params[count] === undefined ? undefined : resolve(md, m.sig.params[count]!, []);
        if (count !== i - 1 || c === undefined || c.k !== "prim" || (c.e !== E.U4 && c.e !== E.I4))
          throw new Unsupported(`the [NativeArrayInfo] array ${names[i]} does not follow its 32-bit count`);
        if (r.k !== "ptr") throw new Unsupported(`the [NativeArrayInfo] parameter ${names[i]} is not a pointer`);
        const of = value(r.of, at);
        params.push({ name: names[i]!, type: { array: of.ir } });
        abiParams.push({ array: of.abi });
        return;
      }
      if (r.k === "ptr") {
        if (r.of.k === "prim" && r.of.e === E.VOID) throw new Unsupported(`${names[i]} is void* (untyped memory)`);
        if (optional) throw new Unsupported(`${names[i]} is an [Optional] pointer`);
        const of = value(r.of, at);
        if (typeof of.abi !== "string" && ("object" in of.abi || "array" in of.abi)) throw new Unsupported(`${names[i]} is a pointer to a pointer`);
        params.push({ name: names[i]!, type: of.ir });
        abiParams.push({ in: of.abi });
        return;
      }
      const v = comIn(r, names[i]!, at);
      const pointerLike = v.abi === "pwstr" || (typeof v.abi !== "string" && "object" in v.abi);
      params.push({ name: names[i]!, type: optional && pointerLike ? { opt: v.ir } : v.ir });
      abiParams.push(optional && pointerLike ? { optional: v.abi } : v.abi);
    });
    return { params, returns, abiParams, result };
  };
  /** A COM parameter or result value: refuses callback / sink interfaces and the OLE automation types. */
  const comIn = (r: RT, name: string, at: string): Lowered => {
    if (r.k === "def") {
      const short = arity(r.full.slice(r.full.lastIndexOf(".") + 1));
      if (["VARIANT", "PROPVARIANT", "SAFEARRAY"].includes(short)) throw new Unsupported(`${name}: ${short} is not projected`);
      const e = universe.get(r.full);
      if (e !== undefined && category(e) === "interface" && win32(e) && SINK.test(short))
        throw new Unsupported(`${name}: ${r.full} is a callback / sink interface (implementing a COM interface in TypeScript is not projected)`);
      if (e !== undefined && category(e) === "delegate") throw new Unsupported(`${name}: a function pointer (${r.full}) is not projected`);
    }
    return value(r, at);
  };
  /** Members of the COM interface `full` (and its ancestors, IUnknown aside) added to `methods`.
   *  In single-inheritance COM, every ancestor method occupies its slot in the derived interface's vtable; dispatching
   *  via the derived `dispatchIid` avoids QueryInterface to intermediate bases (which breaks real `CFileOpenSave` on
   *  Windows when calling `IModalWindow::Show` instead of `IFileOpenDialog::Show` / `IFileSaveDialog::Show`). */
  const addComInterface = (cls: string, owner: string, full: string, methods: unknown[], taken: Set<string>, dispatchIid?: string, depth = 0): void => {
    if (isUnknown(full) || depth > 32) return;
    let e: Entry, base: number, iid: string;
    try { e = entry(full); base = comBase(full); iid = dispatchIid ?? guidOf(full); } catch (err) {
      if (err instanceof Unsupported) { skipped.push(`${owner}: ${err.message}`); return; }
      throw err;
    }
    const os = attr(e.def.attrs, "SupportedOSPlatformAttribute")?.args[0];
    e.def.methods.forEach((m, index) => {
      const at = `${full}.${m.name}`;
      let name = camel(m.name);
      if (name === "close" || name === "handle" || name === "create") name = "com" + pascal(name); // the Lease's own / the constructor
      if (!canDeclareMember(skipped, taken, cls, at, name)) return;
      try {
        const s = comMethod(e.md, m, at);
        taken.add(name);
        methods.push({ name, params: s.params, returns: s.returns, thread: "main" });
        members[memberId(module, cls, name)] = { kind: "instance", class: owner, iid, slot: base + index, params: s.abiParams, result: s.result, sta: true,
          ...(typeof os === "string" ? { os } : {}) };
      } catch (err) {
        skipUnsupported(skipped, at, err);
      }
    });
    const b = resolve(e.md, e.def.interfaces[0]!.type, []);
    if (b.k === "def") addComInterface(cls, owner, b.full, methods, taken, iid, depth + 1);
  };
  /** The COM interface a CLSID's projection is created as: the root's `Name=IInterface`, else `IName`. */
  const coclassInterface = (full: string): string => {
    const named = coclassIfaces.get(full);
    if (named !== undefined) return named;
    const short = universe.get(full)!.def.name;
    const same = [...universe.keys()].filter(k => k.endsWith(".I" + short) && category(universe.get(k)!) === "interface");
    if (same.length === 1) return same[0]!;
    throw new Unsupported(`the CLSID names no interface (${same.length === 0 ? "no I" + short : "several I" + short}): root it as ${short}=<interface>`);
  };
  /** Lowers an enum / struct now (their layout is needed by the user); a refusal propagates. */
  const need = (full: string, at: string): void => {
    if (!done.has(full)) lowerType(full);
    const why = done.get(full);
    if (why !== undefined) throw new Unsupported(`${full}: ${why}`);
    void at;
  };
  /** An event handler or another delegate argument. The runtime has one delegate (lith-core winrt/delegate.rs): its vtable's
   *  Invoke(this, word, word) posts the call to the program, so a delegate that wants an answer or other arguments is refused
   *  (winrt/table.rs refuses such a table too). */
  const callback = (t: RT, at: string, member: string): { ir: IrType; abi: Abi } => {
    if (t.k !== "def") throw new Unsupported("not a delegate");
    let sig: readonly RT[], names: readonly string[];
    const e = universe.get(t.full);
    if (e === undefined && arity(t.full) === "Windows.Foundation.TypedEventHandler") { sig = t.args; names = ["sender", "args"]; }
    else if (e === undefined && arity(t.full) === "Windows.Foundation.EventHandler") { sig = [{ k: "prim", e: E.OBJECT }, t.args[0]!]; names = ["sender", "args"]; }
    else {
      const d = entry(t.full);
      if (category(d) !== "delegate") throw new Unsupported(`${t.full} is not a delegate`);
      const invoke = d.def.methods.find(m => m.name === "Invoke");
      if (invoke === undefined) throw new Unsupported(`${t.full} has no Invoke`);
      if (invoke.sig.ret !== undefined) throw new Unsupported(`the delegate ${t.full} returns a value (a synchronous callback answer is not implemented)`);
      sig = invoke.sig.params.map(p => resolve(d.md, p, t.args));
      names = paramNames(invoke);
    }
    const params: IrParam[] = [];
    const abis: Abi[] = [];
    sig.forEach((r, i) => {
      if ((r.k === "prim" && r.e === E.OBJECT) || (r.k === "def" && r.full === "System.Object")) {
        const cast = casts.get(member);
        if (i !== 1 || !cast) { abis.push("inspectable"); return; }
        if (cast.length !== 1) throw new WinmdRootError(member + ": expected one event argument type");
        r = { k: "def", full: byIr.get(cast[0]!) ?? cast[0]!, args: [] };
        if (category(entry(r.full)) !== "class") throw new WinmdRootError(member + ": expected a runtime class");
        unusedCasts.delete(member);
      }
      const v = handedOver(value(r, at));
      params.push({ name: names[i]!, type: v.ir });
      abis.push(v.abi);
    });
    const word = (a: Abi): boolean => typeof a === "string" ? !["f32", "f64", "guid"].includes(a) : !("struct" in a || "array" in a);
    if (abis.length > 2 || !abis.every(word))
      throw new Unsupported(`the delegate ${t.full} takes other than two integer / pointer arguments (the generic delegate's Invoke(this, word, word))`);
    return { ir: { callback: { params, mode: "async" } }, abi: { delegate: iidOf(t), invoke: abis } };
  };
  const paramNames = (m: Method): string[] =>
    ScopeNamer.parameters(m.sig.params.map((_, i) => camel(m.params.find(x => x.seq === i + 1)?.name ?? "")));

  /** A collection parameter: the TypeScript array is passed as lith-core's own IIterable / IVectorView / IVector
   *  object, which answers QueryInterface for these PIIDs of the element type (`impl`). */
  const collectionArgument = (r: RT, abi: Abi): Abi => {
    if (r.k !== "def" || r.args.length !== 1 || typeof abi === "string") return abi;
    const base = arity(r.full);
    if (base !== "Windows.Foundation.Collections.IVector" && base !== "Windows.Foundation.Collections.IVectorView" && base !== "Windows.Foundation.Collections.IIterable") return abi;
    const of = signature(r.args[0]!);
    const piid = (generic: string): string => iidOfSignature(`pinterface(${FOUNDATION_PIIDS[generic]};${of})`);
    return { ...abi, impl: { iterable: piid("Windows.Foundation.Collections.IIterable`1"), iterator: piid("Windows.Foundation.Collections.IIterator`1"),
      vectorView: piid("Windows.Foundation.Collections.IVectorView`1"), vector: piid("Windows.Foundation.Collections.IVector`1") } };
  };
  /** A value the system hands over: WinRT lets any object element of a collection be null. */
  const handedOver = (v: { ir: IrType; abi: Abi }): { ir: IrType; abi: Abi } => {
    const abi = v.abi, ir = v.ir;
    if (typeof abi === "string" || typeof ir !== "object") return v;
    const element = (ir: IrType, abi: Abi): { ir: IrType; abi: Abi } =>
      typeof abi !== "string" && "object" in abi ? { ir: { opt: ir }, abi: { ...abi, nullable: true } } : handedOver({ ir, abi });
    if (("vector" in abi || "vectorView" in abi || "iterable" in abi) && "array" in ir) {
      const e = element(ir.array as IrType, abi.of as Abi);
      return { ir: { array: e.ir }, abi: { ...abi, of: e.abi } };
    }
    if (("map" in abi || "mapView" in abi) && "map" in ir) {
      const [key, value] = ir.map as [IrType, IrType];
      const e = element(value, abi.value as Abi);
      return { ir: { map: [key, e.ir] }, abi: { ...abi, value: e.abi } };
    }
    return v;
  };
  /** A result that is an array has no size in the vtable call (ReceiveArray is not implemented). */
  const received = <T extends { abi: Abi }>(v: T): T => {
    if (typeof v.abi !== "string" && "array" in v.abi) throw new Unsupported("a result that is an array (ReceiveArray) is not projected");
    return v;
  };
  /** A method's IR shape and ABI: parameters, result (async results unwrapped). `taken`: a collection result as a setter takes it. */
  const method = (md: Winmd, m: Method, args: readonly RT[], at: string, member: string): { params: IrParam[]; returns: IrType; async: boolean; abiParams: Abi[]; result: Abi; taken?: { ir: IrType; abi: Abi } } => {
    const names = paramNames(m);
    const params: IrParam[] = [];
    const abiParams: Abi[] = [];
    m.sig.params.forEach((p, i) => {
      const flags = m.params.find(x => x.seq === i + 1)?.flags ?? 0;
      const r = resolve(md, p, args);
      if ((flags & PARAM.OUT) !== 0 || r.k === "byref") throw new Unsupported(r.k === "byref" && r.of.k === "szarray" ? "fill / receive arrays are not projected" : "out-parameters are not projected");
      const isDelegate = r.k === "def" && universe.has(r.full) && category(universe.get(r.full)!) === "delegate";
      const isFoundationDelegate = r.k === "def" && (arity(r.full) === "Windows.Foundation.TypedEventHandler" || arity(r.full) === "Windows.Foundation.EventHandler");
      if (isDelegate || isFoundationDelegate) {
        const c = callback(r, at, member);
        params.push({ name: names[i]!, type: c.ir });
        abiParams.push(c.abi);
        return;
      }
      const v = value(r, at);
      params.push({ name: names[i]!, type: v.ir });
      abiParams.push(collectionArgument(r, v.abi));
    });
    if (m.sig.ret === undefined) return { params, returns: "void", async: false, abiParams, result: "void" };
    const ret = resolve(md, m.sig.ret, args);
    if (ret.k === "def") {
      const base = arity(ret.full);
      const handler = (h: string, hargs: readonly RT[]): string => hargs.length === 0 ? guidOf(h) : iidOfSignature(`pinterface(${guidOf(h)};${hargs.map(signature).join(";")})`);
      if (base === "Windows.Foundation.IAsyncAction")
        return { params, returns: "void", async: true, abiParams, result: { async: "action", iid: guidOf(ret.full), handler: handler("Windows.Foundation.AsyncActionCompletedHandler", []), of: "void" } };
      if (base === "Windows.Foundation.IAsyncActionWithProgress")
        return { params, returns: "void", async: true, abiParams, result: { async: "action", iid: iidOf(ret), handler: handler("Windows.Foundation.AsyncActionWithProgressCompletedHandler`1", ret.args), of: "void", progress: true } };
      if (base === "Windows.Foundation.IAsyncOperation" || base === "Windows.Foundation.IAsyncOperationWithProgress") {
        let of = handedOver(received(value(ret.args[0]!, at)));
        // a lookup that finds nothing completes with null; only a picker's or dialog's null is the user's cancellation
        if (typeof of.abi !== "string" && "object" in of.abi && !/(Picker|Dialog)\./.test(member)) of = { ir: { opt: of.ir }, abi: { ...of.abi, nullable: true } };
        const h = base === "Windows.Foundation.IAsyncOperation" ? "Windows.Foundation.AsyncOperationCompletedHandler`1" : "Windows.Foundation.AsyncOperationWithProgressCompletedHandler`2";
        return { params, returns: of.ir, async: true, abiParams, result: { async: "operation", iid: iidOf(ret), handler: handler(h, ret.args), of: of.abi, ...(base === "Windows.Foundation.IAsyncOperation" ? {} : { progress: true }) } };
      }
    }
    const strings = casts.get(member)?.join(",") === "StringMap";
    const taken = received(value(ret, at, strings));
    const v = handedOver(taken);
    if (strings) unusedCasts.delete(member);
    return { params, returns: v.ir, async: false, abiParams, result: v.abi, taken };
  };

  const verbs: Record<string, string> = { get: "get", put: "set", add: "on", remove: "off" };
  /** Members of interface `iface` (instantiated with `args`) added to `methods`; `taken` holds the names already used. */
  const addInterface = (cls: string, owner: string, iface: RT, kind: WinRtMember["kind"], statics: boolean, sta: boolean,
    methods: unknown[], taken: Set<string>, seen: Set<string>): void => {
    if (iface.k !== "def") return;
    const key = signatureOrName(iface);
    if (seen.has(key)) return;
    seen.add(key);
    if (iface.args.length > 0 && !universe.has(iface.full)) {
      skipped.push(`${owner}: implements ${arity(iface.full)}<…> (its members are not projected; the value converts as a collection where it is a result)`);
      return;
    }
    let e: Entry;
    try { e = entry(iface.full); } catch (err) { if (err instanceof Unsupported) { skipped.push(`${owner}: ${err.message}`); return; } throw err; }
    if (iface.args.length > 0) { skipped.push(`${owner}: implements ${arity(iface.full)}<…> (parameterized interfaces are projected as collections, not members)`); return; }
    let iid: string;
    try { iid = iidOf(iface); } catch (err) { if (err instanceof Unsupported) { skipped.push(`${iface.full}: ${err.message}`); return; } throw err; }
    e.def.methods.forEach((m, index) => {
      const overload = attr(m.attrs, "OverloadAttribute");
      const metaName = overload !== undefined && typeof overload.args[0] === "string" ? overload.args[0] : m.name;
      const at = `${iface.full}.${metaName}`;
      const accessor = (m.flags & MD.SPECIAL_NAME) !== 0 ? /^(get|put|add|remove)_(.*)$/.exec(metaName) : null;
      let name = accessor ? verbs[accessor[1]!]! + accessor[2]! : camel(metaName);
      if (name === "close" || name === "handle") name = "winrt" + pascal(name); // the Lease's own
      const allow = memberFilter.get(owner);
      if (allow !== undefined && !allow.has(name)) return;
      if (!canDeclareMember(skipped, taken, cls, at, name)) return;
      try {
        const s = method(e.md, m, iface.args, at, cls + "." + name);
        // WinRT has no non-null annotation: a synchronous object result may be null (an absent property, a Try… lookup),
        // so it is optional; a factory method constructs, and its object is never null (a failure is an HRESULT)
        if (!s.async && kind !== "factory" && typeof s.result !== "string" && "object" in s.result) {
          s.returns = { opt: s.returns };
          s.result = { ...s.result, nullable: true };
        }
        taken.add(name);
        const slot = 6 + index;
        methods.push({ name, params: s.params, returns: s.returns, ...(s.async ? { async: true } : {}), ...(statics ? { static: true } : {}),
          ...(sta ? { thread: "main" } : {}) });
        members[memberId(module, cls, name)] = { kind, class: owner, iid, slot, params: s.abiParams, result: s.result, ...(sta ? { sta: true as const } : {}) };
        // a mutable collection property: also a whole-collection setter
        if (accessor?.[1] !== "get" || statics || !m.sig.ret) return;
        const ret = resolve(e.md, m.sig.ret, iface.args);
        const setter = "set" + accessor[2];
        if (ret.k === "def" &&
          (arity(ret.full) === "Windows.Foundation.Collections.IVector" || arity(ret.full) === "Windows.Foundation.Collections.IMap") && !taken.has(setter) &&
          !e.def.methods.some(x => x.name === "put_" + accessor[2])) {
          const isMap = arity(ret.full).endsWith("IMap");
          taken.add(setter);
          methods.push({ name: setter, params: [{ name: "items", type: s.taken!.ir }], ...(sta ? { thread: "main" } : {}) });
          members[memberId(module, cls, setter)] = { kind: isMap ? "map-replace" : "vector-replace", class: owner, iid, slot, params: [s.taken!.abi], result: "void",
            collection: iidOf(ret), ...(sta ? { sta: true as const } : {}) };
        }
      } catch (err) {
        skipUnsupported(skipped, at, err);
      }
    });
    // required interfaces of an interface
    for (const r of e.def.interfaces) addInterface(cls, owner, resolve(e.md, r.type, iface.args), kind, statics, sta, methods, taken, seen);
  };
  const signatureOrName = (t: RT): string => t.k === "def" ? `${t.full}<${t.args.map(signatureOrName).join(",")}>` : t.k;

  const lowerType = (full: string): void => {
    if (done.has(full)) return;
    done.set(full, undefined);
    try {
      const e = entry(full);
      const name = irName(full);
      const cat = category(e);
      if (e.def.generics.length > 0) throw new Unsupported("a parameterized type is projected only through its instantiations");
      if (cat === "enum") {
        const u = underlying(e);
        const lits = e.def.fields.filter(f => (f.flags & FD.LITERAL) !== 0);
        if (lits.length === 0) throw new Unsupported("an enum without members has no value");
        const used = new Set<string>();
        const cases = lits.map(f => {
          let n = win32(e) ? f.name : camel(f.name); // Win32 enums keep their SDK spelling (SIGDN_FILESYSPATH)
          if (!isIdent(n) || n === "kind") n = f.name;
          if (used.has(n) || !isIdent(n)) throw new Unsupported(`the member ${f.name} has no usable name`);
          used.add(n);
          return { name: n };
        });
        enums[name] = { winrt: full, underlying: u, values: lits.map(f => Number(f.constant ?? 0)) }; // WinRT enums are 32-bit
        // a newer system may hand over a value this metadata does not list: the case after the last carries it
        let unlisted = "unrecognized";
        while (used.has(unlisted)) unlisted += "_";
        decls.push({ kind: "enum", name, cases: [...cases, { name: unlisted, fields: [{ name: "value", type: u === "u32" ? "u32" : "i32" }] }] });
        return;
      }
      // Real Windows.Win32.winmd encodes COM CLSIDs as empty ValueTypes carrying [GuidAttribute] (fixtures use System.Object).
      const isWin32CoClass = win32(e) && (cat === "class" || (cat === "struct" && e.def.methods.length === 0 && e.def.fields.length === 0 && attr(e.def.attrs, "GuidAttribute") !== undefined));
      if (cat === "struct" && !isWin32CoClass) {
        const l = layoutOf(e.def, f => value(resolve(e.md, f.type, []), `${full}.${f.name}`), why => { throw new Unsupported(why); });
        if (l.overlaps) throw new Unsupported("a struct with overlapping fields (a union) has no value form");
        const named = l.fields.map(f => { const n = camel(f.field.name); return { ...f, name: isIdent(n) ? n : f.field.name }; });
        const fields: IrParam[] = named.map(f => ({ name: f.name, type: f.value.ir }));
        structs[name] = { winrt: full, size: l.size, align: l.align, fields: named.map(f => ({ name: f.name, offset: f.offset, abi: f.value.abi })) };
        decls.push({ kind: "struct", name, fields });
        return;
      }
      if (cat === "delegate") throw new Unsupported("a delegate is projected only as a parameter (a callback)");
      if (cat === "attribute") throw new Unsupported("an attribute is metadata, not an API");
      const methods: unknown[] = [];
      const taken = new Set<string>();
      if (cat === "interface" && win32(e)) {
        comBase(full);
        guidOf(full);
        addComInterface(name, full, full, methods, taken);
        decls.push({ kind: "class", name, methods });
        return;
      }
      if (isWin32CoClass) {
        const clsid = attr(e.def.attrs, "GuidAttribute");
        if (clsid === undefined || e.def.methods.length > 0 || e.def.fields.length > 0)
          throw new Unsupported("a Win32 class other than a CLSID (the Apis functions: P/Invoke is not projected)");
        const iface = coclassInterface(full);
        const ie = entry(iface);
        if (category(ie) !== "interface" || !win32(ie)) throw new Unsupported(`${iface} is not a COM interface`);
        comBase(iface);
        const iid = guidOf(iface);
        taken.add("create");
        methods.push({ name: "create", static: true, returns: { ref: name }, thread: "main" });
        members[memberId(module, name, "create")] = { kind: "cocreate", class: guidOf(full), iid, slot: 0, params: [], result: { object: iid, type: iface }, sta: true };
        addComInterface(name, full, iface, methods, taken);
        decls.push({ kind: "class", name, methods, requires: { comClasses: [full] } });
        return;
      }
      const seen = new Set<string>();
      const threading = attr(e.def.attrs, "ThreadingAttribute");
      const sta = threading !== undefined && threading.args[0] === 1;
      const requires: Record<string, string[]> = {};
      if (cat === "class") {
        // factory / statics interfaces first (their method names win), then the default constructor
        for (const a of e.def.attrs) {
          const factory = a.type === META + "ActivatableAttribute" && typeof a.args[0] === "string";
          if (!factory && !(a.type === META + "StaticAttribute" && typeof a.args[0] === "string")) continue;
          addInterface(name, full, { k: "def", full: typeName(a.args[0] as string), args: [] }, factory ? "factory" : "static", true, sta, methods, taken, seen);
          requires.winrtClasses = [full];
        }
        const allow = memberFilter.get(full);
        if (e.def.attrs.some(a => a.type === META + "ActivatableAttribute" && typeof a.args[0] !== "string")) {
          // `create`, or `createDefault` when a factory method took that name
          const ctor = taken.has("create") ? "createDefault" : "create";
          if (allow === undefined || allow.has(ctor)) {
            taken.add(ctor);
            methods.unshift({ name: ctor, static: true, returns: { ref: name }, ...(sta ? { thread: "main" } : {}) });
            members[memberId(module, name, ctor)] = { kind: "activate", class: full, iid: iidOf(defaultInterface(e)), slot: 0, params: [],
              result: { object: iidOf(defaultInterface(e)), type: full }, ...(sta ? { sta: true as const } : {}) };
            requires.winrtClasses = [full];
          }
        }
        const ifs = [...e.def.interfaces].sort((a, b) => Number(attr(b.attrs, "DefaultAttribute") !== undefined) - Number(attr(a.attrs, "DefaultAttribute") !== undefined));
        for (const i of ifs) addInterface(name, full, resolve(e.md, i.type, []), "instance", false, sta, methods, taken, seen);
      } else {
        addInterface(name, full, { k: "def", full, args: [] }, "instance", false, false, methods, taken, seen);
      }
      decls.push({ kind: "class", name, methods, ...(Object.keys(requires).length > 0 ? { requires } : {}) });
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      done.set(full, err.message);
      skipped.push(`${full}: ${err.message}`);
    }
  };

  // roots: WinRT full names or IR names; a Win32 CLSID may name its interface (`FileOpenDialog=IFileOpenDialog`);
  // a WinRT type may limit projected members with `Type#member` so transitive graphs stay small.
  const byIr = new Map<string, string>();
  for (const full of universe.keys()) if (!full.includes("`")) byIr.set(irName(full), full);
  const rootNames: string[] = [];
  const refusedRoots: string[] = [];
  const plain: string[] = [];
  const plainSeen = new Set<string>();
  const addPlain = (r: string): void => { if (!plainSeen.has(r)) { plainSeen.add(r); plain.push(r); } };
  for (const root of roots) {
    const hash = root.indexOf("#");
    if (hash >= 0) {
      const [t, m] = [root.slice(0, hash), root.slice(hash + 1)];
      const tf = universe.has(t) ? t : byIr.get(t);
      if (tf === undefined) refusedRoots.push(`root "${root}": ${t} is not declared in the metadata given`);
      else {
        let set = memberFilter.get(tf);
        if (set === undefined) { set = new Set<string>(); memberFilter.set(tf, set); }
        set.add(m);
        addPlain(t);
      }
      continue;
    }
    const eq = root.indexOf("=");
    if (eq < 0) { addPlain(root); continue; }
    const [c, i] = [root.slice(0, eq), root.slice(eq + 1)];
    const cf = universe.has(c) ? c : byIr.get(c), iff = universe.has(i) ? i : byIr.get(i);
    if (cf === undefined || iff === undefined) refusedRoots.push(`root "${root}": ${cf === undefined ? c : i} is not declared in the metadata given`);
    else { coclassIfaces.set(cf, iff); addPlain(c); }
  }
  for (const r of plain) {
    const full = universe.has(r) ? r : byIr.get(r);
    if (full === undefined) { rootNames.push(r); continue; } // reachable() reports it
    lowerType(full);
    const why = done.get(full);
    if (why !== undefined) refusedRoots.push(`root "${r}" cannot be projected: ${full}: ${why}`);
    rootNames.push(irName(full));
  }
  if (unusedCasts.size) throw new WinmdRootError("unmatched WinRT cast: " + [...unusedCasts].join(", "));
  if (refusedRoots.length > 0) throw new WinmdRootError(refusedRoots.join("; "));
  // event tokens (add_X results, remove_X arguments): one built-in struct, whatever metadata defines it
  decls.push({ kind: "struct", name: TOKEN_NAME, fields: [{ name: "value", type: "i64" }] });
  structs[TOKEN_NAME] = { winrt: TOKEN, size: 8, align: 8, fields: [{ name: "value", offset: 0, abi: "i64" }] };
  const sorted = decls.sort((a, b) => ((a as { name: string }).name < (b as { name: string }).name ? -1 : 1));
  return { ...projection("windows", module, sorted, [...new Set(skipped)].sort()), members, structs, enums, roots: rootNames };
}

export class WinmdRootError extends Error {}

/** The `<x>.winrt.gen.ts` dispatch table of the projected declarations (keys sorted: deterministic). */
export function emitWinRtTable(l: WinRtLowered, decls: ReadonlySet<string>, module: string, roots: readonly string[]): string {
  const out = [
    "// SPDX-License-Identifier: MIT",
    `// Generated by \`lith bindgen winmd\`: the WinRT dispatch table of module ${module}, roots ${roots.join(", ")}.`,
    "// Do not edit: re-run lith bindgen. The WinRT Transport performs a method id by this table: QueryInterface the object",
    "// (instance) or the activation factory of `class` (factory / static) for `iid`, then call vtable slot `slot` (IUnknown and",
    "// IInspectable fill 0–5) with `params` and an [out, retval] `result` through lith:ffi fromPointer; an `async` result",
    "// registers the one GenericWinRtDelegate (lith-core winrt) with expected_iid = `handler`. `sta` runs on the STA queue.",
    "// Structs carry their C layout (offsets in bytes, 64-bit Windows); enums their ABI values by case tag.",
    "export type WinRtAbi = string | { readonly [k: string]: unknown };",
    "export interface WinRtMember {",
    '  readonly kind: "activate" | "factory" | "static" | "instance" | "vector-replace" | "map-replace" | "cocreate";',
    "  readonly class: string;",
    "  readonly iid: string;",
    "  readonly slot: number;",
    "  readonly params: readonly WinRtAbi[];",
    "  readonly result: WinRtAbi;",
    "  readonly sta?: true;",
    "  readonly collection?: string;",
    "  readonly os?: string;",
    "}",
    "export const WINRT_MEMBERS: Readonly<Record<string, WinRtMember>> = {",
    ...tableRows(l.members, decls, true),
    "};",
    "export const WINRT_STRUCTS: Readonly<Record<string, { readonly winrt: string; readonly size: number; readonly align: number;",
    "  readonly fields: ReadonlyArray<{ readonly name: string; readonly offset: number; readonly abi: WinRtAbi }> }>> = {",
    ...tableRows(l.structs, decls),
    "};",
    "/** Enum ABI values by case tag. */",
    "export const WINRT_ENUMS: Readonly<Record<string, { readonly winrt: string; readonly underlying: \"i32\" | \"u32\"; readonly values: ReadonlyArray<number> }>> = {",
    ...tableRows(l.enums, decls),
    "};",
  ];
  return out.join("\n") + "\n";
}
