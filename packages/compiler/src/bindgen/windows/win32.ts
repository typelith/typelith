import { FD, MD, TD, fullName, type Method, type SigType, type TypeDef, type Winmd } from "./winmd-read.ts";
import { IrError, assertSupportedCallingConv } from "../ir.ts";
import type { Abi, SymbolDecl } from "../clang/c.ts";
import { definitions, indexNames, parentOf, scalar } from "./win32-data.ts";

/** Win32Metadata static exports use the x64/arm64 platform ABI. Preserve
 * pointer and out parameters as addresses, never marshal them as COM objects. */
export function lowerImports(files: readonly Winmd[], roots: readonly string[]): { symbols: SymbolDecl[]; rest: string[] } {
  const types = new Map<string, { md: Winmd; def: TypeDef }>();
  const candidates = new Map<string, { md: Winmd; m: Method }[]>();
  for (const { md, def, full } of definitions(files)) {
    types.set(full, { md, def });
    for (const m of def.methods) if (m.pinvoke) indexNames(candidates, { md, m }, [m.name, full + "." + m.name]);
  }
  function abi(md: Winmd, t: SigType, depth = 0): Abi {
    if (depth > 16) throw new IrError("recursive P/Invoke type");
    if (t.k === "ptr" || t.k === "byref") return "pointer";
    if (t.k === "prim") {
      const a = scalar.get(t.e);
      if (a) return a.abi;
    }
    if (t.k === "named" && t.table !== "spec") {
      const name = fullName(md, t.table, t.row);
      const e = types.get(name);
      if (e) {
        const fields = e.def.fields.filter(f => !(f.flags & FD.STATIC));
        const parent = parentOf(e.md, e.def);
        if ((e.def.flags & TD.INTERFACE) !== 0 || parent === "System.MulticastDelegate" || (parent === "System.Object" && !t.value)) return "pointer";
        if (fields.length === 1 && (parent === "System.Enum" || e.def.attrs.some(a => a.type.endsWith(".NativeTypedefAttribute"))))
          return abi(e.md, fields[0]!.type, depth + 1);
      }
      throw new IrError("unsupported P/Invoke value " + name);
    }
    throw new IrError("unsupported P/Invoke signature " + JSON.stringify(t));
  }
  const symbols: SymbolDecl[] = [], rest: string[] = [];
  for (const root of new Set(roots)) {
    const matches = candidates.get(root);
    if (!matches) { rest.push(root); continue; }
    if (matches.length !== 1) throw new IrError("ambiguous DLL export " + root + ", qualify with namespace and type");
    const { md, m } = matches[0]!;
    assertSupportedCallingConv(root, m.sig.convention === 0x05);
    const { library, entry, flags } = m.pinvoke!;
    if (!(m.flags & MD.STATIC) || !(m.flags & 0x2000) || m.sig.hasThis || m.sig.generic || !entry || !library ||
        ![0, 0x100, 0x200, 0x300].includes(flags & 0x700))
      throw new IrError("unsupported static DLL import " + root);
    symbols.push({ name: m.name, library, entry, args: m.sig.params.map(t => abi(md, t)),
      result: m.sig.ret ? abi(md, m.sig.ret) : "void" });
  }
  return { symbols, rest };
}
