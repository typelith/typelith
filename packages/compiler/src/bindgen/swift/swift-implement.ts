// `lith bindgen swift --implement <Protocol>`: the delegate TypeScript supplies. For each protocol, a class
// `Lith_<Protocol>` is added to the interface as if the module declared it, with its Swift source, which swift-emit.ts
// writes into the glue: its initializer takes one function for each method, and the roots / lowering treat it like any
// class. A method's completion handler reaches the function as a `Lith_<Protocol>_<method>` object whose `call` answers
// the system, once, whenever the program is done (after an `ack`, say).
import { IrError } from "../ir.ts";
import { printSwiftType, type SDecl, type SParam, type SType } from "./swift-syntax.ts";

export const SYNTHETIC = "Lith_";

type Func = Extract<SDecl, { k: "func" }>;
type TypeDecl = Extract<SDecl, { k: "type" }>;

const named = (name: string): SType => ({ k: "named", name, args: [] });
const VOID = named("Swift.Void");
/** No `->`, `-> Void` and `-> ()` are one thing. */
const isVoid = (t: SType): boolean => t.k === "tuple" ? t.items.length === 0 : ["Void", "Swift.Void", "()"].includes(printSwiftType(t));

function classDecl(name: string, attrs: TypeDecl["attrs"], members: readonly SDecl[]): TypeDecl {
  return { k: "type", kind: "class", name, attrs, modifiers: ["public", "final"], generics: [], inherits: [], where: [], members };
}

/** `userNotificationCenter(_:didReceive:…)` is `didReceive`: a delegate's methods share their first name. */
function shortName(f: Func, all: readonly Func[]): string {
  const shared = all.filter(o => o.name === f.name).length > 1;
  return shared && f.params.length > 1 && f.params[1]!.label !== "_" ? f.params[1]!.label : f.name;
}

/** The declarations (and their sources) that implement `protocol`, a protocol of the interface of `module`. */
export function implement(decls: readonly SDecl[], spec: string, module: string): { decls: SDecl[]; sources: Map<string, string>; protocol: string } {
  // `Protocol=a,b` implements only those methods (a method whose parameters cannot cross would keep the whole class out)
  const [protocol, selected] = spec.split("=") as [string, string?];
  const only = selected?.split(",");
  const short = protocol.startsWith(module + ".") ? protocol.slice(module.length + 1) : protocol;
  const found = decls.find((d): d is TypeDecl => d.k === "type" && d.kind === "protocol" && d.name === short);
  if (found === undefined) throw new IrError(`bindgen swift: --implement ${protocol}: not a protocol of ${module}`);
  const funcs = found.members.filter((m): m is Func => m.k === "func");
  // the completion-handler form of a method, not the async one beside it: its answer can come later
  const methods = funcs.filter(f => !(f.async && funcs.some(o => !o.async && o.name === f.name && o.params[1]?.label === f.params[1]?.label)));
  const cls = SYNTHETIC + short;
  const out: SDecl[] = [];
  const sources = new Map<string, string>();
  const init: SParam[] = [];
  const fields: string[] = [], assigns: string[] = [], bodies: string[] = [];
  const taken = new Set<string>();
  for (const f of methods) {
    let name = shortName(f, funcs);
    while (taken.has(name)) name += "_";
    taken.add(name);
    // a method left out is not looked at: its signature may be one that cannot cross
    if (only !== undefined && !only.includes(name)) continue;
    if (f.async || f.throws || f.generics.length > 0 || !isVoid(f.result))
      throw new IrError(`bindgen swift: --implement ${short}.${f.name}: only methods that answer through a completion handler, or not at all`);
    const last = f.params[f.params.length - 1];
    const handler = last?.type.k === "fn" && isVoid(last.type.result) ? last.type : undefined;
    const passed: SType[] = f.params.map(p => p.type);
    const args: string[] = f.params.map((_, i) => `a${i}`);
    f.params.forEach((p, i) => {
      // an error is told as its domain and code, which is what tells one failure from another
      const inner = p.type.k === "opt" ? p.type.of : p.type;
      if (inner.k !== "any" || inner.of.k !== "named" || inner.of.name !== "Swift.Error") return;
      const told = (e: string): string => `"\\((${e} as NSError).domain) \\((${e} as NSError).code)"`;
      passed[i] = p.type.k === "opt" ? { k: "opt", of: named("Swift.String") } : named("Swift.String");
      args[i] = p.type.k === "opt" ? `a${i}.map { ${told("$0")} }` : told(`a${i}`);
    });
    // a property list (`[String: Any]`, CoreBluetooth's advertisement) has no wire form: the method is told without it
    const kept = f.params.map((p, i) => /\bAny\b|Foundation\.NSNumber/.test(printSwiftType(p.type)) ? -1 : i).filter(i => i >= 0);
    if (handler !== undefined) {
      const done = `${cls}_${name}`;
      const values = handler.params.map((_, i) => `x${i}`);
      const signature = `(${handler.params.map(printSwiftType).join(", ")}) -> Swift.Void`;
      const call: Func = { k: "func", name: "call", attrs: [], modifiers: ["public"], generics: [], where: [], async: false, throws: false, result: VOID,
        params: handler.params.map((type, i) => ({ label: "_", name: handler.params.length === 1 ? "value" : values[i]!, type, attrs: [], hasDefault: false })) };
      out.push(classDecl(done, found.attrs, [call]));
      sources.set(done, [
        `final class ${done}: @unchecked Sendable {`,
        `  private var handler: (${signature})?`,
        `  init(_ handler: @escaping ${signature}) { self.handler = handler }`,
        `  func call(${handler.params.map((t, i) => `_ x${i}: ${printSwiftType(t)}`).join(", ")}) {`,
        `    let once = handler; handler = nil; once?(${values.join(", ")})`,
        "  }",
        "}",
      ].join("\n"));
      passed[passed.length - 1] = named(done);
      args[args.length - 1] = `${done}(a${f.params.length - 1})`;
    }
    const shown = kept.map(i => passed[i]!);
    const type: SType = { k: "fn", params: shown, result: VOID, async: false, throws: false, attrs: ["escaping"] };
    init.push({ label: name, name, type, attrs: ["escaping"], hasDefault: false });
    const swift = `(${shown.map(printSwiftType).join(", ")}) -> Swift.Void`;
    fields.push(`  private let f_${name}: ${swift}`);
    assigns.push(`    f_${name} = ${name}`);
    // a function type is printed with its own attributes (@escaping @Sendable)
    const signature = f.params.map((p, i) => `${p.label} a${i}: ${printSwiftType(p.type)}`).join(", ");
    bodies.push(`  func ${f.name}(${signature}) { f_${name}(${kept.map(i => args[i]).join(", ")}) }`);
  }
  const missing = only?.find(n => !taken.has(n));
  if (missing !== undefined) throw new IrError(`bindgen swift: --implement ${short}: no method ${missing}`);
  out.push(classDecl(cls, found.attrs, [{ k: "init", attrs: [], modifiers: ["public"], failable: false, generics: [], where: [], async: false, throws: false, params: init }]));
  sources.set(cls, [
    `final class ${cls}: NSObject, ${module}.${short} {`,
    ...fields,
    `  init(${init.map(p => `${p.name}: ${printSwiftType(p.type)}`).join(", ")}) {`,
    ...assigns,
    "    super.init()",
    "  }",
    ...bodies,
    "}",
  ].join("\n"));
  return { decls: out, sources, protocol: short };
}

/** `--mutable <Class>`: `Lith_Mutable_<Class>.of(value)`, its mutable copy. `mutableCopy()` is NSObject's, answers `Any` and
 *  is in no interface; a framework that changes or deletes an object wants the `<Mutable>` class of it. */
export function mutable(decls: readonly SDecl[], cls: string, module: string): { decls: SDecl[]; sources: Map<string, string> } {
  const copy = cls.replace(/^([A-Z]{2})/, "$1Mutable");
  for (const name of [cls, copy]) {
    if (!decls.some(d => d.k === "type" && d.kind === "class" && d.name === name)) throw new IrError(`bindgen swift: --mutable ${cls}: ${module} has no class ${name}`);
  }
  if (copy === cls) throw new IrError(`bindgen swift: --mutable ${cls}: no class with a Mutable name beside it`);
  const name = `${SYNTHETIC}Mutable_${cls}`;
  const of: Func = { k: "func", name: "of", attrs: [], modifiers: ["public", "static"], generics: [], where: [], async: false, throws: false,
    result: named(`${module}.${copy}`), params: [{ label: "_", name: "value", type: named(`${module}.${cls}`), attrs: [], hasDefault: false }] };
  const source = [`enum ${name} {`, `  static func of(_ value: ${module}.${cls}) -> ${module}.${copy} { value.mutableCopy() as! ${module}.${copy} }`, "}"].join("\n");
  return { decls: [classDecl(name, [], [of])], sources: new Map([[name, source]]) };
}
