// Clang owns preprocessing and declaration parsing. Only lower named
// external symbols, so unsupported types elsewhere in an SDK do not leak in.
import { IrError, ScopeNamer, assertSupportedCallingConv } from "../ir.ts";

interface Ast {
  kind: string;
  name?: string;
  mangledName?: string;
  type?: { qualType: string; desugaredQualType?: string };
  inner?: Ast[];
  storageClass?: string;
  tls?: string;
  variadic?: boolean;
}

export type Abi = "pointer" | "void" | "bool" | "float" | "double" |
  "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "int64" | "uint64";
export interface SymbolDecl {
  name: string;
  library: string;
  entry: string;
  args?: Abi[]; // absent for a data export
  result: Abi;
  retained?: boolean;
}

const primitives = new Map<string, Abi>([
  ["void", "void"], ["_Bool", "bool"], ["signed char", "int8"], ["unsigned char", "uint8"],
  ["short", "int16"], ["unsigned short", "uint16"], ["int", "int32"], ["unsigned int", "uint32"],
  ["long long", "int64"], ["unsigned long long", "uint64"], ["float", "float"], ["double", "double"],
]);

// Clang spells an explicit calling convention as an attribute of the function type. Calls use the target's default, so only that
// one and attributes that leave the call alone pass.
const DEFAULT_CONVENTION = (platform: string): string => platform === "windows" ? "ms_abi" : "sysv_abi";
const PLAIN_ATTRIBUTES = new Set(["noreturn", "nothrow", "ns_returns_retained"]);

export function lowerC(ast: unknown, roots: readonly string[], library: string, platform: string, charAbi: () => "int8" | "uint8"): SymbolDecl[] {
  const tu = ast as Ast;
  if (tu?.kind !== "TranslationUnitDecl" || !Array.isArray(tu.inner)) throw new IrError("expected a Clang JSON TranslationUnitDecl");
  const aliases = new Map<string, string>();
  const symbols = new Map<string, Ast>();
  for (const d of tu.inner) {
    if (!d.name) continue;
    if (d.kind === "TypedefDecl" && d.type) aliases.set(d.name, d.type.desugaredQualType ?? d.type.qualType);
    if (d.kind === "FunctionDecl" || d.kind === "VarDecl") symbols.set(d.name, d);
  }
  function abi(raw: string, name: string): Abi {
    let t = raw;
    const seen = new Set<string>();
    for (;;) {
      t = t.replace(/\b(const|volatile|restrict|_Nonnull|_Nullable|_Null_unspecified)\b/g, "").trim();
      if (t.endsWith("*") || /\(\s*\*\s*\)\s*\(/.test(t)) return "pointer";
      if (t === "long") return platform === "windows" ? "int32" : "int64";
      if (t === "unsigned long") return platform === "windows" ? "uint32" : "uint64";
      if (t === "char") return charAbi();
      const a = primitives.get(t);
      if (a) return a;
      const alias = aliases.get(t);
      if (!alias || seen.has(t)) throw new IrError(name + ": unsupported C ABI type " + raw);
      seen.add(t);
      t = alias;
    }
  }
  if (!roots.length) throw new IrError("bindgen c: empty roots");
  return [...new Set(roots)].map(name => {
    const d = symbols.get(name);
    if (!d?.type || d.storageClass === "static" || d.tls) throw new IrError(name + ": no external C declaration");
    // Mach-O stores the user-label prefix in the AST. dlsym adds it itself.
    const label = d.mangledName;
    const entry = label && (platform === "macos" || platform === "ios") ? label.replace(/^_/, "") : label ?? name;
    const base = { name, library, entry };
    if (d.kind === "VarDecl") return { ...base, result: abi(d.type.desugaredQualType ?? d.type.qualType, name) };
    const proto = d.type.qualType;
    assertSupportedCallingConv(name, !!d.variadic || proto.includes("...") || proto.includes("(*") || proto.endsWith("()"));
    for (const [, attribute] of `${proto} ${d.type.desugaredQualType ?? ""}`.matchAll(/__attribute__\(\((\w+)/g))
      if (attribute !== DEFAULT_CONVENTION(platform) && !PLAIN_ATTRIBUTES.has(attribute!)) throw new IrError(`${name}: the function type has ${attribute}, which may change how it is called`);
    const result = abi(proto.slice(0, proto.indexOf("(")), name);
    const args = (d.inner ?? []).filter(p => p.kind === "ParmVarDecl").map(p => abi(p.type!.desugaredQualType ?? p.type!.qualType, name));
    const retained = d.inner?.some(a => a.kind === "CFReturnsRetainedAttr") ?? false;
    if (retained && result !== "pointer") throw new IrError(name + ": CF retained result must be a pointer");
    return { ...base, args, result, retained };
  });
}

const reads: Record<Exclude<Abi, "void">, string> = {
  pointer: "BigUint64", bool: "Uint8", float: "Float32", double: "Float64", int8: "Int8", uint8: "Uint8",
  int16: "Int16", uint16: "Uint16", int32: "Int32", uint32: "Uint32", int64: "BigInt64", uint64: "BigUint64",
};

/** Static lith:ffi prototypes, shared by Clang and Win32 ImplMap. Library
 * handles stay live for the module lifetime, including retained CF leases. */
export function emitExports(decls: readonly SymbolDecl[], names = new ScopeNamer()): string {
  if (!decls.length) return "";
  const lines = ['import { DynamicLibrary as $Library, fromPointer as $fn, toBuffer as $bytes } from "lith:ffi";',
    'import type { FfiPointerInput as $Pointer } from "lith:ffi";'];
  const libs = [...new Set(decls.map(d => d.library))];
  libs.forEach((lib, i) => lines.push(`const $lib${i} = new $Library(${JSON.stringify(lib)});`));
  for (const symbol of decls) {
    const d = { ...symbol, name: names.claim(symbol.name) };
    const lib = "$lib" + libs.indexOf(d.library);
    const addr = `${lib}.getSymbol(${JSON.stringify(d.entry)})`;
    if (!d.args) {
      if (d.result === "void") throw new IrError(d.name + ": void data export");
      const read = reads[d.result];
      const size = Number(read.match(/\d+$/)![0]) / 8;
      lines.push(`export function ${d.name}() { const b = $bytes(${addr}, ${size}); return new DataView(b.buffer, b.byteOffset, b.byteLength).get${read}(0${size === 1 ? "" : ", true"})${d.result === "bool" ? " !== 0" : ""}; }`);
      continue;
    }
    const call = `$fn(${addr}, ${JSON.stringify({ arguments: d.args, return: d.result })} as const)`;
    if (!d.retained) { lines.push(`export const ${d.name} = ${call};`); continue; }
    const params = d.args.map((a, i) => "a" + i + ": " + (a === "pointer" ? "$Pointer" : a === "bool" ? "boolean" : a.endsWith("64") ? "bigint | number" : "number"));
    lines.push(`const $${d.name} = ${call};`,
      `const $release${d.name} = $fn(${lib}.getSymbol("CFRelease"), { arguments: ["pointer"], return: "void" } as const);`,
      `export function ${d.name}(${params.join(", ")}) {`,
      `  let pointer = $${d.name}(${d.args.map((_, i) => "a" + i).join(", ")});`,
      "  if (pointer === 0n) return null;",
      `  async function close(): Promise<void> { const p = pointer; pointer = 0n; if (p !== 0n) $release${d.name}(p); }`,
      "  return { get pointer() { return pointer; }, close, [Symbol.asyncDispose]: close };", "}");
  }
  return lines.join("\n") + "\n";
}
