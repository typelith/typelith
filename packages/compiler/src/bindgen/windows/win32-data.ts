// The data half of Win32Metadata: what a static DLL export is called with. `lowerImports` (win32.ts) gives the
// functions; this gives the constants (`CF_UNICODETEXT`), enums (`HOT_KEY_MODIFIERS`), GUID constants (`FOLDERID_*`) and struct
// layouts (`CREDENTIALW`, `NOTIFYICONDATAW`) the callers marshal through pointers. Layout is the x64 / arm64 Windows ABI
// (LLP64, natural alignment, ClassLayout packing, FieldLayout unions); the x86 variants Win32Metadata keeps beside
// them (`[SupportedArchitecture]`) are never picked.
import { pushTo } from "../../hir/tree/arrays.ts";
import { E, FD, TD, fullName, type Field, type SigType, type TypeDef, type Winmd } from "./winmd-read.ts";
import { IrError, ScopeNamer, isIdent } from "../ir.ts";
import type { Abi } from "../clang/c.ts";
import { layoutOf } from "./winmd-layout.ts";

export interface LayoutField { name: string; offset: number; size: number; type: string }
export type DataDecl =
  | { kind: "guid"; name: string; bytes: number[] }
  | { kind: "const"; name: string; value: number | bigint | string }
  | { kind: "enum"; name: string; members: Array<[string, number | bigint]> }
  | { kind: "struct"; name: string; size: number; align: number; fields: LayoutField[] };

export const scalar = new Map<number, { abi: Abi; size: number }>([
  [E.I1, { abi: "int8", size: 1 }], [E.U1, { abi: "uint8", size: 1 }], [E.I2, { abi: "int16", size: 2 }], [E.U2, { abi: "uint16", size: 2 }],
  [E.CHAR, { abi: "uint16", size: 2 }], [E.I4, { abi: "int32", size: 4 }], [E.U4, { abi: "uint32", size: 4 }],
  [E.I8, { abi: "int64", size: 8 }], [E.U8, { abi: "uint64", size: 8 }], [E.I, { abi: "int64", size: 8 }], [E.U, { abi: "uint64", size: 8 }],
  [E.R4, { abi: "float", size: 4 }], [E.R8, { abi: "double", size: 8 }], [E.BOOLEAN, { abi: "bool", size: 1 }],
]);

const ARCH_ATTR = "Windows.Win32.Foundation.Metadata.SupportedArchitectureAttribute";
const GUID_ATTR = "Windows.Win32.Foundation.Metadata.GuidAttribute";
const X64 = 2;

/** Win32Metadata keeps one TypeDef per architecture for structs whose layout differs; x64 and arm64 share the 64-bit one. */
export function supportsX64(def: TypeDef): boolean {
  const a = def.attrs.find(x => x.type === ARCH_ATTR);
  if (!a) return true;
  const flags = Number(a.args[0] ?? 0);
  return (flags & X64) !== 0; // an ARM64-only layout is not this one, whichever the metadata lists first
}

export function parentOf(md: Winmd, def: TypeDef): string {
  const b = def.extends;
  return b?.k === "named" && b.table !== "spec" ? fullName(md, b.table, b.row) : "";
}

export function definitions(files: readonly Winmd[]): Array<{ md: Winmd; def: TypeDef; full: string }> {
  return files.flatMap(md => md.types.map(def => ({ md, def, full: fullName(md, "def", def.row) })));
}

export function indexNames<T>(index: Map<string, T[]>, item: T, keys: string[]): void {
  for (const key of new Set(keys)) {
    pushTo(index, key, item);
  }
}

export function lowerData(files: readonly Winmd[], roots: readonly string[]): { decls: DataDecl[]; rest: string[] } {
  const defs = definitions(files);
  const byFull = new Map<string, typeof defs>();
  for (const e of defs) indexNames(byFull, e, [e.full, e.def.name]);

  /** The TypeDef a signature names, in the context of the struct being laid out (nested anonymous types hang off it). */
  function resolve(md: Winmd, t: SigType, within: TypeDef | undefined): { md: Winmd; def: TypeDef } | "guid" {
    if (t.k !== "named" || t.table === "spec") throw new IrError("unsupported struct field type " + JSON.stringify(t));
    if (t.table === "def") return { md, def: md.types[t.row - 1]! };
    const ref = md.typeRefs[t.row - 1]!;
    const full = fullName(md, "ref", t.row);
    if (full === "System.Guid") return "guid";
    if (ref.scope !== undefined) {
      const parent = md.typeRefs[ref.scope - 1]!;
      const cands = md.types.filter(d => d.name === ref.name && md.nested.has(d.row) && md.types[md.nested.get(d.row)! - 1]!.name === parent.name);
      const own = cands.find(d => md.nested.get(d.row) === within?.row) ?? (cands.length === 1 ? cands[0] : undefined);
      if (own) return { md, def: own };
    }
    const found = (byFull.get(full) ?? []).filter(e => supportsX64(e.def));
    if (found.length !== 1) throw new IrError(`struct field type ${full}: ${found.length ? "ambiguous" : "not in the given metadata"}`);
    return found[0]!;
  }

  interface Sized { size: number; align: number; type: string }
  const memo = new Map<TypeDef, Sized & { fields?: LayoutField[] }>();
  function sized(md: Winmd, t: SigType, within: TypeDef | undefined, depth: number): Sized {
    if (depth > 16) throw new IrError("recursive struct layout");
    if (t.k === "ptr" || t.k === "byref") return { size: 8, align: 8, type: "pointer" };
    if (t.k === "prim") {
      const s = scalar.get(t.e);
      if (s) return { size: s.size, align: s.size, type: s.abi };
    }
    if (t.k === "array") {
      if (t.len === undefined) throw new IrError("a fixed array needs one dimension with a size");
      const e = sized(md, t.of, within, depth + 1);
      return { size: e.size * t.len, align: e.align, type: `${e.type}[${t.len}]` };
    }
    if (t.k === "other" && t.e === 0x1b) return { size: 8, align: 8, type: "pointer" };
    if (t.k === "named") {
      const r = resolve(md, t, within);
      if (r === "guid") return { size: 16, align: 4, type: "GUID" };
      return layout(r.md, r.def, depth + 1);
    }
    throw new IrError("unsupported struct field type " + JSON.stringify(t));
  }
  function layout(md: Winmd, def: TypeDef, depth: number): Sized & { fields?: LayoutField[] } {
    const hit = memo.get(def);
    if (hit) return hit;
    const base = parentOf(md, def);
    let out: Sized & { fields?: LayoutField[] };
    if (base === "System.MulticastDelegate") out = { size: 8, align: 8, type: "pointer" };
    else if (base === "System.Enum" || def.attrs.some(a => a.type.endsWith(".NativeTypedefAttribute"))) {
      out = sized(md, def.fields.find(f => !(f.flags & FD.STATIC))!.type, def, depth);
    } else if (base === "System.ValueType") {
      const l = layoutOf(def, f => sized(md, f.type, def, depth), why => { throw new IrError(why); });
      out = { size: l.size, align: l.align, type: def.name, fields: l.fields.map(f => ({ name: f.field.name, offset: f.offset, size: f.value.size, type: f.value.type })) };
    } else throw new IrError(`${def.name}: not a value type (${base || "no base"})`);
    memo.set(def, out);
    return out;
  }

  // constants: `Apis` literals, GUID fields, and members of Win32 enums (`CF_UNICODETEXT` is a member of `CLIPBOARD_FORMAT`)
  const constants = new Map<string, Field[]>();
  for (const e of defs) {
    if (e.def.flags & TD.WINDOWS_RUNTIME || (e.def.name !== "Apis" && parentOf(e.md, e.def) !== "System.Enum")) continue;
    for (const f of e.def.fields) {
      if (!(f.flags & FD.STATIC)) continue;
      if (f.constant === undefined && !f.attrs.some(a => a.type === GUID_ATTR)) continue;
      indexNames(constants, f, [f.name, e.def.name + "." + f.name, e.full + "." + f.name]);
    }
  }

  const decls: DataDecl[] = [], rest: string[] = [];
  for (const root of new Set(roots)) {
    const k = constants.get(root);
    if (k) {
      if (k.length !== 1) throw new IrError("ambiguous constant " + root + ", qualify with namespace and Apis");
      const f = k[0]!;
      const g = f.attrs.find(a => a.type === GUID_ATTR);
      if (g) {
        const [d1, d2, d3, ...tail] = g.args.map(Number);
        const b = new Uint8Array(16), v = new DataView(b.buffer);
        v.setUint32(0, d1!, true); v.setUint16(4, d2!, true); v.setUint16(6, d3!, true);
        tail.forEach((x, i) => { b[8 + i] = x; });
        decls.push({ kind: "guid", name: f.name, bytes: [...b] });
      } else decls.push({ kind: "const", name: f.name, value: f.constant! });
      continue;
    }
    const types = (byFull.get(root) ?? []).filter(e => supportsX64(e.def) && !(e.def.flags & TD.WINDOWS_RUNTIME)); // those of the Windows Runtime belong to its classes (winmd-emit.ts)
    if (!types.length) { rest.push(root); continue; }
    if (types.length !== 1) throw new IrError("ambiguous type " + root + ", qualify with namespace");
    const { md, def } = types[0]!;
    const base = parentOf(md, def);
    if (base === "System.Enum") {
      const members: Array<[string, number | bigint]> = def.fields.flatMap(f => f.flags & FD.STATIC && f.constant !== undefined && typeof f.constant !== "string" ? [[f.name, f.constant]] : []);
      decls.push({ kind: "enum", name: def.name, members });
    // a class of COM is a struct without fields
    } else if (base === "System.ValueType" && def.fields.some(f => !(f.flags & FD.STATIC)) && !def.attrs.some(a => a.type.endsWith(".NativeTypedefAttribute"))) {
      const l = layout(md, def, 0);
      decls.push({ kind: "struct", name: def.name, size: l.size, align: l.align, fields: l.fields! });
    } else { rest.push(root); }
  }
  return { decls, rest };
}

const num = (v: number | bigint | string): string => typeof v === "bigint" ? v + "n" : typeof v === "string" ? JSON.stringify(v) : String(v);

export function emitData(decls: readonly DataDecl[], scope = new ScopeNamer()): string {
  const lines: string[] = [];
  const key = (n: string): string => isIdent(n) ? n : JSON.stringify(n);
  for (const item of decls) {
    const d = { ...item, name: scope.claim(item.name) };
    switch (d.kind) {
      case "guid": lines.push(`export const ${d.name} = new Uint8Array([${d.bytes.join(", ")}]);`); break;
      case "const": lines.push(`export const ${d.name} = ${num(d.value)};`); break;
      case "enum": lines.push(`export const ${d.name} = { ${d.members.map(([n, v]) => `${key(n)}: ${num(v)}`).join(", ")} } as const;`); break;
      case "struct":
        lines.push(`export const ${d.name} = { size: ${d.size}, align: ${d.align}, fields: { ${d.fields.map(f =>
          `${key(f.name)}: { offset: ${f.offset}, size: ${f.size}, type: ${JSON.stringify(f.type)} }`).join(", ")} } } as const;`);
        break;
    }
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}
