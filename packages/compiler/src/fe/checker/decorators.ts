// What a decorator refers to.
import { declarations, expression, fileName, fileOf, immediateAliased, importModule, kind, nodeName, parent, specifierKey, symbolAt, symbolFlags, symbolName, text, valueDeclaration, type Checker, type Node } from "./checker.gen.ts";
import { K_CallExpression, K_ExportDeclaration, K_ExportSpecifier, K_Identifier, K_ImportDeclaration, K_ImportSpecifier, K_ModuleBlock, K_PropertyAccessExpression, K_SourceFile, K_StringLiteral, SF_Alias } from "./flags.gen.ts";
import { fileKey, unalias, type ModuleParams } from "./nodes.ts";

/** The names `<module key>#<name>` that a decorator goes through: of each import and re-export on the way, and of the declaration. */
export function decoratorTargets(c: Checker, d: Node, params: ModuleParams): readonly string[] {
  if (params.macroDecorators.size === 0) return [];
  let x = expression(d);
  if (kind(x) === K_CallExpression) x = expression(x);
  if (kind(x) === K_PropertyAccessExpression) x = nodeName(x);
  const out: string[] = [];
  if (kind(x) !== K_Identifier) return out;
  let sym = symbolAt(c, x);
  for (let i = 0; sym && i < 64; i++) {
    const first = declarations(sym)[0];
    if (first === undefined) break;
    if (!(symbolFlags(sym) & SF_Alias)) {
      out.push(`${fileKey(params, fileName(fileOf(first)))}#${symbolName(sym)}`);
      break;
    }
    const key = specifierTarget(c, first, params);
    if (key !== "") out.push(key);
    sym = immediateAliased(c, sym);
  }
  return out;
}
/** `<module key>#<imported name>` of an import or export specifier of another module; "" for anything else. */
function specifierTarget(c: Checker, n: Node, params: ModuleParams): string {
  const d = kind(n) === K_ImportSpecifier ? parent(parent(parent(n))) : kind(n) === K_ExportSpecifier ? parent(parent(n)) : 0 as Node;
  const from = d && (kind(d) === K_ImportDeclaration || kind(d) === K_ExportDeclaration) ? importModule(d) : 0 as Node;
  const module = from ? symbolAt(c, from) : 0 as ReturnType<typeof symbolAt>, file = module ? valueDeclaration(module) : 0 as Node;
  return file && kind(file) === K_SourceFile ? `${fileKey(params, fileName(file))}#${text(specifierKey(n))}` : "";
}

/** A mark of the library: `internal` or `nonEnumerable` of lith:internal:core. */
export function isLibraryMark(c: Checker, d: Node, mark: "internal" | "nonEnumerable"): boolean {
  const x = expression(d);
  if (kind(x) !== K_Identifier) return false;
  const sym = unalias(c, symbolAt(c, x)), first = sym && symbolName(sym) === mark ? declarations(sym)[0] : undefined;
  if (first === undefined || kind(parent(first)) !== K_ModuleBlock) return false;
  const name = nodeName(parent(parent(first)));
  return kind(name) === K_StringLiteral && text(name) === "lith:internal:core";
}
