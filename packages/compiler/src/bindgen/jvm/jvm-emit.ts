// `lith bindgen android`: classes of Java as classes over `jni` of lith:ffi. What is written here uses public names only, so it is
// what a person would write by hand.
import { ScopeNamer, Unsupported, canDeclareMember, isIdent } from "../ir.ts";
import { parseFieldType, parseMethodType, type JType } from "../../util/jvm-signature.ts";
import { compareLex } from "../../hir/ids.ts";
import { ACC, type Annotation, type ClassFile, type Member } from "./jvm-class.ts";

export interface JavaClasses { readonly code: string; readonly count: number; readonly skipped: readonly string[] }
export type JavaThread = "main" | "pool";
export interface JavaThreads {
  readonly classes: ReadonlyMap<string, JavaThread>;
  readonly members: ReadonlyMap<string, JavaThread>;
}

const NONNULL = new Set(["Landroidx/annotation/NonNull;", "Landroidx/annotation/RecentlyNonNull;", "Landroid/annotation/NonNull;",
  "Landroid/support/annotation/NonNull;", "Lorg/jetbrains/annotations/NotNull;", "Ljavax/annotation/Nonnull;", "Llombok/NonNull;"]);
const MAIN = new Set(["Landroidx/annotation/UiThread;", "Landroidx/annotation/MainThread;", "Landroid/annotation/UiThread;",
  "Landroid/annotation/MainThread;", "Landroid/support/annotation/UiThread;", "Landroid/support/annotation/MainThread;"]);
const PRIM_NAME: Readonly<Record<string, string>> = { Z: "Boolean", B: "Byte", C: "Char", S: "Short", I: "Int", J: "Long", F: "Float", D: "Double" };
const PRIMITIVES: Readonly<Record<string, readonly [string, string]>> = { Z: ["boolean", "boolean"], B: ["byte", "number"], C: ["char", "string"], S: ["short", "number"],
  I: ["int", "number"], J: ["long", "bigint"], F: ["float", "number"], D: ["double", "number"], V: ["void", "void"] };
const ELEMENTS: Readonly<Record<string, string>> = { B: "Uint8Array", S: "Int16Array", I: "Int32Array", F: "Float32Array", D: "Float64Array", C: "string" };
const VALUES: Readonly<Record<string, string>> = { String: "string", Boolean: "boolean", Byte: "number", Short: "number", Integer: "number", Long: "bigint", Float: "number", Double: "number", Character: "string" };
/** What every generated class has from `jni.JavaObject`, and every class of JavaScript. */
const TAKEN = ["constructor", "as", "className", "close", "is", "isSame", "toString", "type"], STATIC = ["implement", "length", "name", "prototype", "arguments", "caller"];

const has = (as: readonly Annotation[], set: ReadonlySet<string>): boolean => as.some(a => set.has(a.type));
const simple = (internal: string): string => internal.slice(internal.lastIndexOf("/") + 1);
const quoted = (text: string): string => JSON.stringify(text);
const dotted = (internal: string): string => internal.replaceAll("/", ".");

export function matchingClasses(classes: readonly ClassFile[], spec: string): ClassFile[] {
  const internal = spec.replaceAll(".", "/");
  return classes.filter(c => c.name === internal || simple(c.name) === spec);
}

function overloadSuffix(desc: string): string {
  const name = (t: JType): string => t.k === "prim" ? PRIM_NAME[t.d] ?? "Void" : t.k === "array" ? name(t.of) + "Array" : t.k === "class" ? simple(t.name).replace(/.*\$/, "") : "Object";
  const ps = parseMethodType(desc).params;
  return ps.length === 0 ? "NoArgs" : ps.map(name).join("");
}

class Emitter {
  readonly all: ReadonlyMap<string, ClassFile>;
  /** The generated name of each root. */
  readonly names: ReadonlyMap<string, string>;
  readonly threads: JavaThreads;
  readonly skipped: string[] = [];
  constructor(all: readonly ClassFile[], roots: readonly ClassFile[], threads: JavaThreads) {
    this.all = new Map(all.map(c => [c.name, c]));
    this.names = new Map(roots.map(c => [c.name, ScopeNamer.safe(simple(c.name))]));
    this.threads = threads;
  }

  /** A type as `jni` takes it. */
  text(t: JType, nonNull: boolean): string {
    if (t.k === "prim") return PRIMITIVES[t.d]![0];
    const name = t.k === "array" ? this.text(t.of, false) + "[]" : t.k === "tvar" ? "java.lang.Object" : dotted(t.name);
    return nonNull ? name : name + "?";
  }
  /** The type that `jni.Value` gives for it, written out, or with `given` that of `jni.Input`. */
  type(t: JType, nonNull: boolean, given: boolean): string {
    if (t.k === "prim") return given && t.d === "J" ? "bigint | number" : PRIMITIVES[t.d]![1];
    let name: string;
    if (t.k === "array") {
      const of = this.type(t.of, false, given);
      const base = (t.of.k === "prim" ? ELEMENTS[t.of.d] : undefined) ?? `${given ? "readonly " : ""}${of.includes(" ") ? `(${of})` : of}[]`;
      name = given ? `${base} | jni.JavaObject<${quoted(this.text(t, true))}>` : base;
    } else {
      const java = t.k === "tvar" ? "java/lang/Object" : t.name, value = java.startsWith("java/lang/") ? VALUES[java.slice(10)] : undefined;
      if (value !== undefined) name = given && value === "bigint" ? "bigint | number" : value;
      else if (given) name = java === "java/lang/Object" || java === "java/lang/CharSequence" ? `jni.Input<${quoted(dotted(java))}>` : `jni.JavaObject<${quoted(dotted(java))}>`;
      else name = this.names.get(java) ?? `jni.Instance<${quoted(dotted(java))}>`;
    }
    return nonNull ? name : name + " | null";
  }
  /** `value`, which `jni` gave for the type, as the generated class. */
  wrap(t: JType, nonNull: boolean, value: string): string {
    if (t.k === "array") {
      const item = this.wrap(t.of, false, "v");
      const expr = value.startsWith("await ") ? `(${value})` : value;
      return item === "v" ? value : `${expr}${nonNull ? "" : "?"}.map(v => ${item})${nonNull ? "" : " ?? null"}`;
    }
    const cls = t.k === "class" ? this.names.get(t.name) : undefined;
    return cls === undefined ? value : nonNull ? `new ${cls}(${value})` : `${cls}.$of(${value})`;
  }

  /** The class and everything it extends or implements, as far as the input says. */
  ancestry(c: ClassFile): string[] {
    const out = new Set<string>();
    const visit = (name: string): void => {
      if (out.has(name)) return;
      out.add(name);
      const of = this.all.get(name);
      for (const n of of === undefined ? [] : [of.superName, ...of.interfaces]) if (n !== undefined) visit(n);
    };
    visit(c.name);
    return [...out.add("java/lang/Object")];
  }
  /** The public methods of a class, then those it inherits. */
  methods(c: ClassFile): { readonly owner: string; readonly member: Member }[] {
    const out = new Map<string, { readonly owner: string; readonly member: Member }>();
    for (const name of this.ancestry(c)) for (const m of this.all.get(name)?.methods ?? []) {
      const own = name === c.name, key = m.name + m.desc;
      if ((m.access & ACC.PUBLIC) === 0 || (m.access & ACC.BRIDGE) !== 0 && !this.reveals(name, m) || (m.access & (ACC.SYNTHETIC | ACC.BRIDGE)) === ACC.SYNTHETIC || m.name === "<clinit>" || out.has(key)) continue;
      if (!own && (m.name === "<init>" || (m.access & ACC.STATIC) !== 0)) continue;
      if (m.name === "toString" && m.desc.startsWith("()") || m.name === "<init>" && (c.access & ACC.ABSTRACT) !== 0) continue;
      out.set(key, { owner: name, member: m });
    }
    return [...out.values()];
  }
  threadOf(c: ClassFile, owner: string, m: Member): JavaThread | undefined {
    const { classes, members } = this.threads;
    return members.get(`${c.name}.${m.name}${m.desc}`) ?? members.get(`${c.name}.${m.name}`)
      ?? members.get(`${owner}.${m.name}${m.desc}`) ?? members.get(`${owner}.${m.name}`)
      ?? classes.get(c.name) ?? classes.get(owner)
      ?? (has(c.annotations, MAIN) || has(m.annotations, MAIN) ? "main" : undefined);
  }

  /** A bridge that only makes the public method of a hidden superclass reachable, and not one beside the method that it calls. */
  reveals(owner: string, bridge: Member): boolean {
    const count = (m: Member): number => parseMethodType(m.desc).params.length;
    return !this.all.get(owner)!.methods.some(m => m.name === bridge.name && (m.access & ACC.BRIDGE) === 0 && count(m) === count(bridge));
  }

  emit(c: ClassFile): string[] {
    const cls = this.names.get(c.name)!, java = dotted(c.name), consts = [`const $${cls} = jni.find(${quoted(java)});`], body: string[] = [];
    const members = this.methods(c), fields = c.fields.filter(f => (f.access & ACC.PUBLIC) !== 0 && (f.access & ACC.SYNTHETIC) === 0);
    const taken = { static: new Set(STATIC), object: new Set(TAKEN) };
    const nonNull = (annotations: readonly Annotation[]): boolean => has(annotations, NONNULL);

    for (const f of fields) {
      const fixed = (f.access & ACC.STATIC) !== 0, side = fixed ? "static " : "", names = fixed ? taken.static : taken.object, t = parseFieldType(f.desc), known = nonNull(f.annotations) || f.constant !== undefined || (f.access & ACC.ENUM) !== 0;
      let name = isIdent(f.name) ? f.name : f.name + "_";
      while (names.has(name)) name += "_";
      if (!canDeclareMember(this.skipped, names, cls, `${java}.${f.name}`, name)) continue;
      names.add(name);
      if (f.constant !== undefined && fixed) {
        const v = f.constant, d = t.k === "prim" ? t.d : "";
        const literal = typeof v === "bigint" ? `${v}n` : typeof v === "string" ? quoted(v) : d === "Z" ? String(v !== 0) : d === "C" ? quoted(String.fromCharCode(v)) : Object.is(v, -0) ? "-0" : String(v);
        body.push(`  static readonly ${name}: ${this.type(t, true, false)} = ${literal};`);
        continue;
      }
      const field = `$${cls}_${fixed ? "$s_" : ""}${name}`, self = fixed ? "" : "this";
      consts.push(`const ${field} = $${cls}.${fixed ? "staticField" : "field"}(${quoted(f.name)}, ${quoted(this.text(t, known))});`);
      body.push(`  ${side}get ${name}(): ${this.type(t, known, false)} { return ${this.wrap(t, known, `${field}.get(${self})`)}; }`);
      if ((f.access & ACC.FINAL) === 0) body.push(`  ${side}set ${name}(value: ${this.type(t, known, true)}) { ${field}.set(${self}${self && ", "}value); }`);
    }

    // The overload with the fewest parameters, or of those one with strings, has the plain name. The others say what they take.
    const arity = (m: Member): number => parseMethodType(m.desc).params.length;
    const other = (m: Member): number => parseMethodType(m.desc).params.filter(p => p.k !== "class" || p.name !== "java/lang/String").length;
    const key = (fixed: boolean, name: string): string => `${fixed ? "s:" : "i:"}${name}`;
    const groups = Map.groupBy(members, ({ member: m }) => key(m.name === "<init>" || (m.access & ACC.STATIC) !== 0, m.name));
    for (const group of groups.values()) {
      group.sort((a, b) => arity(a.member) - arity(b.member) || other(a.member) - other(b.member) || compareLex(a.member.desc, b.member.desc));
      group.forEach(({ owner, member: m }, i) => {
        const create = m.name === "<init>", fixed = create || (m.access & ACC.STATIC) !== 0, names = fixed ? taken.static : taken.object, own = create ? "create" : m.name;
        let name = i === 0 ? own : own + overloadSuffix(m.desc);
        if (!isIdent(name)) name += "_";
        while (names.has(name) || i > 0 && groups.has(key(fixed, name))) name += "_";
        if (!canDeclareMember(this.skipped, names, cls, `${java}.${m.name}${m.desc}`, name)) return;
        names.add(name);
        const t = parseMethodType(m.desc), params = this.parameters(m, t.params), thread = this.threadOf(c, owner, m), certain = create || nonNull(m.annotations);
        const result: JType = create ? { k: "class", name: c.name, args: [] } : t.returns, returns = result.k === "prim" && result.d === "V" ? "void" : this.type(result, certain, false);
        const constant = `$${cls}_${fixed ? "$s_" : ""}${name}`, args = [...fixed ? [] : ["this"], ...params.map(p => p.name)].join(", ");
        const types = `arguments: [${params.map(p => quoted(p.text)).join(", ")}]${create ? "" : `, return: ${quoted(this.text(result, certain))}`}${thread === undefined ? "" : `, thread: ${quoted(thread)}`}`;
        consts.push(`const ${constant} = $${cls}.${create ? "constructorMethod(" : `${fixed ? "staticMethod" : "method"}(${quoted(m.name)}, `}{ ${types} });`);
        const call = `${constant}(${args})`, async = thread !== undefined, later = async && this.wrap(result, certain, "v") !== "v", value = this.wrap(result, certain, later ? `await ${call}` : call);
        body.push(`  ${fixed ? "static " : ""}${later ? "async " : ""}${name}(${params.map(p => `${p.name}: ${p.given}`).join(", ")}): ${async ? `Promise<${returns}>` : returns} { ${returns === "void" && !async ? "" : "return "}${value}; }`);
      });
    }
    if ((c.access & ACC.INTERFACE) !== 0) this.implement(c, cls, java, members.map(entry => entry.member), body);

    return ["", ...consts, `/** \`${java}\` */`, `export class ${cls} extends jni.JavaObject<${this.ancestry(c).map(n => quoted(dotted(n))).join(" | ")}> {`,
      `  constructor(object: jni.Instance<${quoted(java)}>) { super(object); }`,
      `  static $of(object: jni.Instance<${quoted(java)}> | null): ${cls} | null { return object && new ${cls}(object); }`, ...body, "}"];
  }
  parameters(m: Member, types: readonly JType[]): { name: string; text: string; given: string; got: string; type: JType; nonNull: boolean }[] {
    const names = ScopeNamer.parameters(types.map((_, i) => m.paramNames?.[i] ?? ""), "p"), offset = types.length - m.paramAnnotations.length;
    return types.map((t, i) => {
      const certain = has(m.paramAnnotations[i - offset] ?? [], NONNULL);
      return { name: names[i]!, type: t, nonNull: certain, text: this.text(t, certain), given: this.type(t, certain, true), got: this.type(t, certain, false) };
    });
  }
  implement(c: ClassFile, cls: string, java: string, members: readonly Member[], body: string[]): void {
    const abstract = members.filter(m => (m.access & ACC.ABSTRACT) !== 0 && !(m.name === "equals" && m.desc === "(Ljava/lang/Object;)Z") && !(m.name === "hashCode" && m.desc === "()I"));
    if (abstract.length === 0) return;
    const seen = new Set<string>(), wanted: string[] = [], given: string[] = [];
    for (const m of abstract) {
      let name = seen.has(m.name) ? m.name + overloadSuffix(m.desc) : m.name;
      if (!isIdent(name)) name += "_";
      seen.add(name);
      const t = parseMethodType(m.desc), params = this.parameters(m, t.params), certain = has(m.annotations, NONNULL), names = params.map(p => p.name).join(", ");
      const isVoid = t.returns.k === "prim" && t.returns.d === "V";
      wanted.push(`    ${name}(${params.map(p => `${p.name}: ${p.got}`).join(", ")}): ${isVoid ? "void" : this.type(t.returns, certain, true)};`);
      given.push(`      ${name}: { ${name === m.name ? "" : `name: ${quoted(m.name)}, `}arguments: [${params.map(p => quoted(p.text)).join(", ")}], return: ${quoted(this.text(t.returns, certain))}, timeout,`,
        `        call(${names}) { ${isVoid ? "" : "return "}methods.${name}(${params.map(p => this.wrap(p.type, p.nonNull, p.name)).join(", ")}); } },`);
    }
    body.push("  /** An object with these functions. `timeout` is how many milliseconds another thread of Java waits for one. */",
      "  static implement(methods: {", ...wanted, `  }, timeout = 5000): jni.Implementation<${quoted(java)}> {`, `    return $${cls}.implement({`, ...given, "    });", "  }");
  }
}

/** `roots` are the classes to write; `classes` also has what they extend. */
export function emitJavaClasses(
  classes: readonly ClassFile[],
  roots: readonly ClassFile[],
  threads: JavaThreads = { classes: new Map(), members: new Map() },
): JavaClasses {
  const e = new Emitter(classes, roots, threads), names = [...e.names.values()], twice = names.find((n, i) => !isIdent(n) || names.indexOf(n) !== i);
  if (twice !== undefined) throw new Unsupported(`"${twice}" cannot be the name of one class`);
  const code = [
    "// SPDX-License-Identifier: MIT",
    "// Generated by `lith bindgen android`. Do not edit: re-run lith bindgen.",
    'import { jni } from "lith:ffi";',
    ...roots.flatMap(c => e.emit(c)),
  ];
  return { code: code.join("\n") + "\n", count: roots.length, skipped: e.skipped };
}
