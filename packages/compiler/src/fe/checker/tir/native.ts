// Only an explicit annotation with this property makes a declaration a build input. The checker resolves aliases,
// including the copy of the type that a standalone binding ships alongside its runtime.
import {
  argumentsOf, declarationList, declarationsOf, elements, expression, hasModifier, initializer, kind, nodeFlags, nodeName, properties,
  propertyOf, symbolAt, text, typeAt, typeNode, type Node,
} from "../checker.gen.ts";
import {
  K_ArrayLiteralExpression, K_Identifier, K_NewExpression, K_ObjectLiteralExpression, K_PropertyAssignment, K_VariableStatement, MF_Export, NF_Const,
} from "../flags.gen.ts";
import { isStringLiteral, skipParens, unalias } from "../nodes.ts";
import { NATIVE_KINDS } from "../../../util/native-kind.ts";
import { ANDROID_FIELDS } from "../../spec/package-manifest.ts";
import type { Writer } from "./writer.ts";

const REQUIREMENTS = "lith:requirements";

export function nativeBinding(w: Writer, all: readonly Node[]): readonly Node[] {
  const { u } = w, { c } = u;
  let binding: Node | undefined, statement: Node | undefined;
  for (const st of all) {
    if (kind(st) !== K_VariableStatement) continue;
    const list = declarationList(st), decls = declarationsOf(list);
    for (const d of decls) {
      const annotation = typeNode(d);
      if (!annotation || !propertyOf(c, typeAt(c, annotation), REQUIREMENTS)) continue;
      if (binding || decls.length !== 1 || kind(nodeName(d)) !== K_Identifier || !(nodeFlags(list) & NF_Const) || hasModifier(st, MF_Export)) {
        u.report(d, "TSS8001", "a module can declare one native binding as a private top-level const");
        return all;
      }
      binding = d;
      statement = st;
    }
  }
  if (!binding) return all;
  w.nativeSymbol = u.symbolOf(binding);
  const error = (at: Node): void => u.report(at || binding!, "TSS8001", "native requirements must be literal objects, arrays and nonempty strings");
  const literal = (n: Node): string => {
    if (isStringLiteral(n) && text(n).trim()) return text(n);
    error(n);
    return "";
  };
  const fields = (n: Node): Map<string, Node> => {
    const out = new Map<string, Node>();
    if (!n || kind(n) !== K_ObjectLiteralExpression) error(n);
    else for (const prop of properties(n)) {
      const key = nodeName(prop);
      if (kind(prop) !== K_PropertyAssignment || (!isStringLiteral(key) && kind(key) !== K_Identifier) || out.has(text(key))) error(prop);
      else out.set(text(key), skipParens(initializer(prop)));
    }
    return out;
  };
  const spec = fields(skipParens(initializer(binding)));
  const scalar = (key: string): string | undefined => {
    const value = spec.get(key);
    spec.delete(key);
    return value === undefined ? undefined : literal(value);
  };
  const platform = scalar("platform"), module = scalar("module"), foreground = scalar("kind");
  if (foreground !== undefined && !NATIVE_KINDS.some(k => k === foreground)) u.report(binding, "TSS8001", "invalid native kind " + foreground);
  const requires: Record<string, string[]> = {};
  for (const [name, array] of fields(spec.get(REQUIREMENTS) ?? (0 as Node))) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) u.report(array, "TSS8001", "invalid native requirement key " + name);
    else if (ANDROID_FIELDS.some(key => key === name)) u.report(array, "TSS8001", name + " belongs in package.json under lith.android");
    else if (kind(array) !== K_ArrayLiteralExpression) error(array);
    else requires[name] = elements(array).map(literal);
  }
  spec.delete(REQUIREMENTS);
  for (const [key, value] of spec) u.report(value, "TSS8001", "unknown native binding field " + key);

  // Only the actual constructor from lith:ffi counts. A module without a binding can load a library dynamically.
  for (const st of all) if (kind(st) === K_VariableStatement) {
    for (const d of declarationsOf(declarationList(st))) {
      const init = skipParens(initializer(d));
      if (!init || kind(init) !== K_NewExpression) continue;
      const target = unalias(c, symbolAt(c, expression(init)));
      if (target && w.names.keyOfSymbol(target) === "lith:ffi#DynamicLibrary") {
        const name = literal(argumentsOf(init)[0] ?? init);
        (requires.libraries ??= []).push(name);
      }
    }
  }
  u.seg.native = { platform, module, kind: foreground, requires };
  return all.filter(st => st !== statement);
}
