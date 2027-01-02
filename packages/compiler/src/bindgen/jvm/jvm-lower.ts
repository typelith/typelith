// Project Java / Kotlin declarations into wire types and handles. jni-emit.ts
// consumes the native descriptors, owners and Kotlin continuation / companion facts.
// Unless Kotlin metadata or a NonNull annotation says otherwise, references are optional.
import { ACC, type Annotation, type ClassFile, type Member } from "./jvm-class.ts";
import { classTypeParams, descriptorOf, parseFieldType, parseMethodType, type JType } from "../../util/jvm-signature.ts";
import { IrError, LEASE_MEMBERS, Unsupported, projection, skipUnsupported, type Projection, type IrType, ScopeNamer, isIdent } from "../ir.ts";
import { isShimListener, simple } from "./jvm-weave.ts";
import { kotlinMetadata, KotlinMetadataError, type KmClass, type KmFunction, type KmJvmSig, type KmPackage, type KmProperty, type KmType, type KotlinMetadata } from "./kotlin-metadata.ts";
import { compareLex } from "../../hir/ids.ts";

/** `--listener`: `remove` of the class `owner` (internal name) takes back the callback object that `add` was given. */
export interface ListenerPair { readonly owner: string; readonly add: string; readonly remove: string }

export interface Lowered extends Projection<"android"> {
  /** How something was projected where that is not obvious (not refusals). */
  readonly notes: readonly string[];
}

export const NONNULL = new Set(["Landroidx/annotation/NonNull;", "Landroidx/annotation/RecentlyNonNull;", "Landroid/annotation/NonNull;",
  "Landroid/support/annotation/NonNull;", "Lorg/jetbrains/annotations/NotNull;", "Ljavax/annotation/Nonnull;", "Llombok/NonNull;"]);
export const MAIN = new Set(["Landroidx/annotation/UiThread;", "Landroidx/annotation/MainThread;", "Landroid/annotation/UiThread;",
  "Landroid/annotation/MainThread;", "Landroid/support/annotation/UiThread;", "Landroid/support/annotation/MainThread;"]);
const PRIM_IR: Readonly<Record<string, string>> = { Z: "bool", B: "i8", C: "u16", S: "i16", I: "i32", J: "i64", F: "f32", D: "f64" };
const BOXES: Readonly<Record<string, string>> = { "java/lang/Boolean": "Z", "java/lang/Byte": "B", "java/lang/Character": "C",
  "java/lang/Short": "S", "java/lang/Integer": "I", "java/lang/Long": "J", "java/lang/Float": "F", "java/lang/Double": "D" };
const PRIM_NAME: Readonly<Record<string, string>> = { Z: "Boolean", B: "Byte", C: "Char", S: "Short", I: "Int", J: "Long", F: "Float", D: "Double" };
const LISTS = new Set(["java/util/List", "java/util/Collection", "java/util/Set", "java/util/ArrayList", "java/util/HashSet", "java/util/LinkedHashSet"]);
const MAPS = new Set(["java/util/Map", "java/util/HashMap", "java/util/LinkedHashMap"]);
/** Kotlin class ids with a fixed JVM form (a `suspend` result's type comes from the metadata, not the erased descriptor). */
const KOTLIN_JVM: Readonly<Record<string, string>> = { "kotlin/Unit": "V", "kotlin/Boolean": "Ljava/lang/Boolean;", "kotlin/Byte": "Ljava/lang/Byte;",
  "kotlin/Char": "Ljava/lang/Character;", "kotlin/Short": "Ljava/lang/Short;", "kotlin/Int": "Ljava/lang/Integer;", "kotlin/Long": "Ljava/lang/Long;",
  "kotlin/Float": "Ljava/lang/Float;", "kotlin/Double": "Ljava/lang/Double;", "kotlin/String": "Ljava/lang/String;", "kotlin/CharSequence": "Ljava/lang/CharSequence;",
  "kotlin/ByteArray": "[B", "kotlin/IntArray": "[I", "kotlin/LongArray": "[J", "kotlin/FloatArray": "[F", "kotlin/DoubleArray": "[D",
  "kotlin/ShortArray": "[S", "kotlin/BooleanArray": "[Z", "kotlin/CharArray": "[C", "kotlin/collections/List": "Ljava/util/List;",
  "kotlin/collections/MutableList": "Ljava/util/List;", "kotlin/collections/Collection": "Ljava/util/Collection;", "kotlin/collections/Set": "Ljava/util/Set;",
  "kotlin/collections/MutableSet": "Ljava/util/Set;", "kotlin/collections/Map": "Ljava/util/Map;", "kotlin/collections/MutableMap": "Ljava/util/Map;",
  "kotlin/Array": "[Ljava/lang/Object;" };
const MAP_KEYS = new Set(["string", "bool", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64"]);
const CONTINUATION = "kotlin/coroutines/Continuation";
const OBJECT_METHODS = new Set(["equals(Ljava/lang/Object;)Z", "hashCode()I", "toString()Ljava/lang/String;"]);

const CAP = (s: string): string => s[0]!.toUpperCase() + s.slice(1);
const safe = ScopeNamer.safe;
/** Raw --members filtering happens before lowering. Keep disposal affinity even
 * when it removes the last UI method, without changing other call threads. */
export function needsMainRelease(cf: ClassFile): boolean {
  return has(cf.annotations, MAIN) || cf.methods.some(m => (m.access & ACC.PUBLIC) !== 0 && has(m.annotations, MAIN));
}

export const has = (as: readonly Annotation[], set: ReadonlySet<string>): boolean => as.some(a => set.has(a.type));
/** Erasure-free JVM spelling of a type (descriptor syntax with generic arguments): what jni-emit.ts reads back. */
function spell(t: JType): string {
  switch (t.k) {
    case "prim": return t.d;
    case "array": return "[" + spell(t.of);
    case "tvar": return `T${t.name};`;
    case "class": {
      const args = t.args.map(a => (a.k === "any" ? "*" : (a.k === "extends" ? "+" : a.k === "super" ? "-" : "") + spell(a.type)));
      return `L${t.name}${args.length === 0 ? "" : `<${args.join("")}>`};`;
    }
  }
}
/** A Kotlin type → the generic JVM type it is spelled as (`kotlin/collections/List<kotlin/String>` → `List<String>`). */
function kmJvm(t: KmType): JType {
  const id = t.classId;
  if (id === undefined) return { k: "tvar", name: "T" };
  const fixed = KOTLIN_JVM[id];
  const args = t.args.map(a => (a === undefined ? { k: "any" as const } : { k: "exact" as const, type: kmJvm(a) }));
  if (fixed !== undefined) {
    const base = parseFieldType(fixed === "V" ? "V" : fixed);
    if (id === "kotlin/Array" && args[0]?.k === "exact") return { k: "array", of: args[0].type };
    return base.k === "class" ? { ...base, args } : base;
  }
  // `a/b/Outer.Inner` → `a/b/Outer$Inner`
  const slash = id.lastIndexOf("/");
  const name = id.slice(0, slash + 1) + id.slice(slash + 1).replace(/\./g, "$");
  return { k: "class", name, args };
}

/** The Kotlin types of a JVM method's parameters; undefined where the metadata does not say (a receiver, a Continuation). */
type JvmParams = readonly (KmType | undefined)[];
const jvmParams = (f: KmFunction): JvmParams => [...(f.receiver ? [undefined] : []), ...f.params.map(p => p.type), ...(f.suspend ? [undefined] : [])];

/** The descriptor kotlinc gives a parameter of type `t`, where the class id alone decides it. */
function erasedParam(t: KmType | undefined): string | undefined {
  if (t?.classId === undefined || t.classId === "kotlin/Unit" || (t.classId.startsWith("kotlin/") && KOTLIN_JVM[t.classId] === undefined)) return undefined;
  const jt = kmJvm(t);
  return (!t.nullable && jt.k === "class" && BOXES[jt.name]) || descriptorOf(jt);
}

/**
 * The JVM method of a Kotlin declaration. kotlinc omits the descriptor when it is the default mapping of the Kotlin signature: then the
 * name, arity and known parameter types must match even if --members kept only one overload.
 */
function jvmMember(methods: readonly Member[], sig: KmJvmSig | undefined, kname: string, params: JvmParams): Member | undefined {
  const name = sig?.name ?? kname;
  if (sig?.desc !== undefined) return methods.find(m => m.name === name && m.desc === sig.desc);
  const of = (m: Member): readonly JType[] => parseMethodType(m.desc).params;
  const hits = methods.filter(m => m.name === name && (m.access & (ACC.SYNTHETIC | ACC.BRIDGE)) === 0 && of(m).length === params.length);
  if (hits.length === 0) return undefined;
  const erased = params.map(erasedParam);
  const exact = hits.filter(m => of(m).every((p, i) => erased[i] === undefined || erased[i] === descriptorOf(p)));
  return exact.length === 1 ? exact[0] : undefined;
}

interface Nullness {
  /** The Kotlin type, when the member has a Kotlin view (nullability of this level and of its arguments). */
  readonly km: KmType | undefined;
  /** Java annotations on this position (ignored when `km` is given). */
  readonly annotations: readonly Annotation[];
}
const JAVA: Nullness = { km: undefined, annotations: [] };

interface Owner {
  readonly cf: ClassFile;
  readonly name: string; // IR name
  readonly km: KmClass | undefined;
  readonly main: boolean;
  /** Classes whose methods the generated base class (`extends`) already carries: not repeated in the subclass. */
  readonly inherited?: ReadonlySet<string> | undefined;
}

class Lowerer {
  readonly module: string;
  readonly classes = new Map<string, ClassFile>();
  readonly metadata = new Map<string, KotlinMetadata | undefined>();
  readonly irName = new Map<string, string>();
  readonly decls: unknown[] = [];
  readonly skipped: string[] = [];

  /** `--cast Class.method=Target,…`: methods declared to return `java.lang.Object` that really return a `Target` (checked on the native side);
   *  several targets give one typed method each (`getSystemServiceAsPowerManager`). */
  readonly casts: ReadonlyMap<string, readonly string[]>;
  /** `--weave`: a woven shim class → the `owner#method(desc)V` specs the driver weaves (its `requires.abstractCallbacks`). */
  readonly shims: ReadonlyMap<string, readonly string[]>;

  constructor(module: string, classes: readonly ClassFile[], casts: ReadonlyMap<string, readonly string[]> = new Map(), shims: ReadonlyMap<string, readonly string[]> = new Map()) {
    this.module = module;
    this.casts = casts;
    this.shims = shims;
    for (const c of classes) this.classes.set(c.name, c);
    for (const c of classes) {
      try { this.metadata.set(c.name, kotlinMetadata(c.annotations)); } catch (e) {
        if (!(e instanceof KotlinMetadataError)) throw e;
        this.metadata.set(c.name, undefined);
        this.skipped.push(`${c.name.replace(/\//g, ".")}: @kotlin.Metadata not readable (${e.message}); read as Java`);
      }
    }
    // IR names: the simple (nested: Outer_Inner) name, package-qualified where two public classes share it
    const wanted = new Map<string, string[]>();
    for (const c of classes) if (this.visible(c)) {
      const base = safe(simple(c.name));
      wanted.set(base, [...(wanted.get(base) ?? []), c.name]);
    }
    for (const [base, names] of wanted) for (const n of names) {
      this.irName.set(n, names.length === 1 ? base : safe(n));
    }
  }

  /** A public, named, non-synthetic class whose enclosing classes are public too (an API type). */
  visible(c: ClassFile): boolean {
    if ((c.access & ACC.PUBLIC) === 0 || (c.access & (ACC.SYNTHETIC | ACC.ANNOTATION)) !== 0) return false;
    let name = c.name;
    for (;;) {
      const own = this.classes.get(name)?.inner.find(i => i.name === name);
      if (own === undefined) return true;
      if (own.simple === undefined || (own.access & ACC.PUBLIC) === 0) return false;
      if (own.outer === undefined) return false; // local class
      const outer = this.classes.get(own.outer);
      if (outer === undefined || (outer.access & ACC.PUBLIC) === 0) return false;
      name = own.outer;
    }
  }
  where(cf: ClassFile, member?: string): string { return cf.name.replace(/\//g, ".").replace(/\$/g, ".") + (member === undefined ? "" : `.${member}`); }

  // ---- types ----

  /** The IR type of the JVM type `t` at a position with nullability `n`. */
  type(t: JType, n: Nullness, param: boolean, tvars: readonly string[]): IrType {
    if (t.k === "prim") {
      if (t.d === "V") return "void";
      return PRIM_IR[t.d]!;
    }
    const nullable = n.km !== undefined ? n.km.nullable : !has(n.annotations, NONNULL);
    const inner = this.reference(t, n, param, tvars);
    return nullable && !(typeof inner === "object" && "callback" in inner) ? { opt: inner } : inner;
  }
  /** Element nullness: the Kotlin argument, else Java's unknown (nullable). */
  arg(n: Nullness, i: number): Nullness { return { km: n.km?.args[i], annotations: [] }; }
  reference(t: Exclude<JType, { k: "prim" }>, n: Nullness, param: boolean, tvars: readonly string[]): IrType {
    if (t.k === "tvar") throw new Unsupported(`generic parameter ${t.name}`);
    if (t.k === "array") {
      if (t.of.k === "prim") return t.of.d === "B" ? "bytes" : { array: PRIM_IR[t.of.d]! };
      return { array: this.type(t.of, this.arg(n, 0), false, tvars) };
    }
    const box = BOXES[t.name];
    if (box !== undefined) return PRIM_IR[box]!;
    if (t.name === "java/lang/String" || t.name === "java/lang/CharSequence") return "string";
    const exact = (i: number): JType => {
      const a = t.args[i];
      if (a === undefined) throw new Unsupported(`raw ${simple(t.name)} (no element type)`);
      if (a.k === "any") throw new Unsupported(`${simple(t.name)}<*> (unknown element type)`);
      if (a.k === "super") throw new Unsupported(`${simple(t.name)}<? super …>`);
      return a.type;
    };
    if (LISTS.has(t.name)) return { array: this.type(exact(0), this.arg(n, 0), false, tvars) };
    if (MAPS.has(t.name)) {
      const key = this.type(exact(0), { km: n.km?.args[0], annotations: [] }, false, tvars);
      const k = typeof key === "object" && "opt" in key ? key.opt : key; // a Java map key: null keys are not projected
      if (typeof k !== "string" || !MAP_KEYS.has(k)) throw new Unsupported(`a map keyed by ${JSON.stringify(k)} (keys are strings or integers)`);
      return { map: [k, this.type(exact(1), this.arg(n, 1), false, tvars)] };
    }
    const cf = this.classes.get(t.name);
    if (cf === undefined || !this.visible(cf)) {
      if (t.name === "java/lang/Object") throw new Unsupported("java.lang.Object has no wire form");
      if (t.name === "android/os/Bundle") throw new Unsupported("android.os.Bundle (batch conversion not projected yet)");
      throw new Unsupported(`type ${t.name.replace(/\//g, ".")} is not in the input`);
    }
    if (param && this.isCallback(cf)) return { callback: this.callback(cf) };
    if (param && (cf.access & ACC.INTERFACE) !== 0 && cf.name !== "java/util/concurrent/Executor") {
      const n = this.abstractCount(cf);
      if (n > 1) this.notes.push(`${this.where(cf)} has ${n} abstract methods: a parameter of it takes an existing object's handle (a TS listener is one Proxy method)`);
    }
    const name = this.declare(cf);
    return { ref: name };
  }

  /** The one abstract method of an interface (none for a marker or a multi-method listener). */
  sam(cf: ClassFile): Member | undefined {
    const abstract = this.abstracts(cf);
    return abstract.length === 1 ? abstract[0]!.m : undefined;
  }
  abstracts(cf: ClassFile): Array<{ m: Member }> { return this.allMethods(cf).filter(m => (m.m.access & ACC.ABSTRACT) !== 0 && !OBJECT_METHODS.has(m.m.name + m.m.desc)); }
  abstractCount(cf: ClassFile): number { return this.abstracts(cf).length; }
  /** Not refusals: facts about how something was projected, listed once each after the refusals. */
  readonly notes: string[] = [];
  callback(cf: ClassFile): Record<string, unknown> {
    const m = this.sam(cf)!;
    if (classTypeParams(cf.signature).length > 0) throw new Unsupported(`${this.where(cf)} is a generic listener`);
    const mt = parseMethodType(m.signature ?? m.desc);
    if (mt.returns.k !== "prim" || mt.returns.d !== "V") throw new Unsupported(`${this.where(cf, m.name)} returns a value (a listener answers nothing)`);
    const scope = new ScopeNamer();
    const params = mt.params.map((p, i) => {
      const t = this.type(p, { km: undefined, annotations: m.paramAnnotations[i] ?? [] }, false, []);
      return { name: scope.claim(m.paramNames?.[i] ?? "", `p${i}`), type: t, native: { jni: spell(p) } };
    });
    return { params, returns: "void", mode: "async" };
  }
  /** A parameter's native facts: its JVM spelling, and for a callback the listener method the Proxy answers. */
  paramNative(p: JType, t: IrType): Record<string, string> {
    if (typeof t !== "object" || !("callback" in t) || p.k !== "class") return { jni: spell(p) };
    const m = this.sam(this.classes.get(p.name)!)!;
    return { jni: spell(p), method: m.name, methodDesc: m.desc };
  }

  // ---- declarations ----

  readonly declared = new Map<string, string | Unsupported>();
  /** Lowers the class `cf` once (on first use or as a root candidate); its IR name. */
  declare(cf: ClassFile): string {
    const state = this.declared.get(cf.name);
    if (typeof state === "string") return state;
    if (state instanceof Unsupported) throw new Unsupported(`${this.where(cf)} is not projected (${state.message})`);
    const name = this.irName.get(cf.name)!;
    this.declared.set(cf.name, name);
    try {
      this.lowerClass(cf, name);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      this.declared.set(cf.name, e);
      this.skipped.push(`${this.where(cf)}: ${e.message}`);
      throw new Unsupported(`${this.where(cf)} is not projected (${e.message})`);
    }
    return name;
  }

  lowerClass(cf: ClassFile, name: string): void {
    const md = this.metadata.get(cf.name);
    if (md !== undefined && md.kind !== 1) throw new Unsupported(`a Kotlin ${md.kind === 2 || md.kind === 4 || md.kind === 5 ? "file facade" : "synthetic class"} (its functions are top-level)`);
    const km = md?.cls;
    if (km !== undefined && km.visibility !== "public") throw new Unsupported(`Kotlin ${km.visibility}`);
    if ((cf.access & ACC.ENUM) !== 0 && cf.superName === "java/lang/Enum") {
      const cases = cf.fields.filter(f => (f.access & ACC.ENUM) !== 0).map(f => ({ name: safe(f.name), native: { jni: f.name } }));
      if (cases.length === 0) throw new Unsupported("an enum without constants");
      for (const m of cf.methods) if ((m.access & ACC.PUBLIC) !== 0 && (m.access & ACC.SYNTHETIC) === 0 && !["values", "valueOf", "<init>", "<clinit>"].includes(m.name))
        this.skipped.push(`${this.where(cf, m.name)}: a member of an enum (the enum is projected as its constants)`);
      this.decls.push({ kind: "enum", name, cases, native: { jni: cf.name, shape: "enum" } });
      return;
    }
    if (classTypeParams(cf.signature).length > 0) throw new Unsupported(`generic class ${simple(cf.name)}<${classTypeParams(cf.signature).join(", ")}>`);
    // TS classes are nominal: a class that is-a another class of the input (its superclass, else its first interface; a woven shim is its
    // abstract class) extends the generated class of it, so it passes where the supertype is a parameter; the base is declared first
    const base = km === undefined ? this.baseOf(cf) : undefined;
    const extendsName = base === undefined ? undefined : this.declare(base);
    const inherited = base === undefined ? undefined : this.ancestry(base);
    const decl: { kind: string; name: string; methods: unknown[]; requires: unknown; native: unknown } = {
      kind: "class", name, methods: [], ...(extendsName !== undefined ? { extends: extendsName } : {}), requires: { jvmClasses: [cf.name], ...(this.shims.has(cf.name) ? { abstractCallbacks: this.shims.get(cf.name)! } : {}) },
      native: { jni: cf.name, shape: (cf.access & ACC.INTERFACE) !== 0 ? "interface" : "class" } };
    this.decls.push(decl); // declared before its members so self references resolve
    const owner: Owner = { cf, name, km, main: has(cf.annotations, MAIN), inherited };
    const methods = km !== undefined ? this.kotlinMembers(owner) : this.javaMembers(owner);
    const members = this.build(methods);
    this.noteListeners(cf, members);
    this.pending.set(name, { decl, base: extendsName, members });
  }

  /** The members of each class, named once every class is lowered: a subclass's names depend on its base chain's. */
  readonly pending = new Map<string, { decl: { methods: unknown[] }; base: string | undefined; members: Built[] }>();
  /**
   * `iface.from(listener)`: the one Proxy of a listener that a method keeps and its counterpart (`--listener`) takes back. A TS function passed
   * straight to such a pair would be a new Java object at each call, so the removal would find nothing (no native code of its own:
   * `Objects.requireNonNull` hands the Proxy back as a handle).
   */
  private readonly listeners = new Set<string>();
  listenerHandle(cf: ClassFile): IrType {
    const callback = this.callback(cf);
    const name = this.declare(cf);
    if (!this.listeners.has(name)) {
      this.listeners.add(name);
      const t: IrType = { callback };
      const jni = `L${cf.name};`;
      this.pending.get(name)!.members.push({ p: { base: "from", m: { ...this.sam(cf)!, name: "from", desc: `(${jni})V` }, from: cf, where: this.where(cf, "from") },
        m: { static: true, params: [{ name: "listener", type: t, native: this.paramNative({ k: "class", name: cf.name, args: [] }, t) }], returns: { ref: name }, requires: {},
          native: { call: "static", owner: "java/util/Objects", jni: "requireNonNull", desc: "(Ljava/lang/Object;)Ljava/lang/Object;", returns: jni } } });
    }
    return { ref: name };
  }
  /** The `--listener` pairs with the callback interfaces both methods of a pair take: a class file does not say which method takes back what another was given. */
  readonly pairs: Array<ListenerPair & { readonly types: ReadonlySet<string> }> = [];
  pair(p: ListenerPair): void {
    const cf = this.classes.get(p.owner)!;
    const taken = (name: string): Set<string> => new Set(this.allMethods(cf).filter(o => o.m.name === name && (o.m.access & ACC.PUBLIC) !== 0).flatMap(o => this.callbackTypes(o.m)));
    const removed = taken(p.remove), types = new Set([...taken(p.add)].filter(t => removed.has(t)));
    if (types.size === 0) throw new IrError(`bindgen android: --listener ${this.where(cf, p.add)}=${p.remove}: the class has no public methods of these names that take the same callback interface`);
    this.pairs.push({ ...p, types });
  }
  /** The interfaces of the input `m` takes a function for. */
  callbackTypes(m: Member): string[] {
    return parseMethodType(m.desc).params.flatMap(p => {
      const cf = p.k === "class" ? this.classes.get(p.name) : undefined;
      return cf !== undefined && this.visible(cf) && this.isCallback(cf) ? [cf.name] : [];
    });
  }
  isCallback(cf: ClassFile): boolean { return (cf.access & ACC.INTERFACE) !== 0 && cf.name !== "java/util/concurrent/Executor" && this.sam(cf) !== undefined; }
  /** Whether `m` of `cf` is one of a declared pair for `listener`; a pair also holds where the class it names inherits the methods, or a subclass has them. */
  paired(cf: ClassFile, m: Member, listener: string): boolean {
    return this.pairs.some(p => (p.add === m.name || p.remove === m.name) && p.types.has(listener) && (this.ancestry(cf).has(p.owner) || this.ancestry(this.classes.get(p.owner)!).has(cf.name)));
  }
  /** Says where several methods of a class take one callback interface: only the caller knows whether one of them takes back what another was given. */
  noteListeners(cf: ClassFile, methods: readonly Built[]): void {
    const by = new Map<string, Set<string>>();
    for (const b of methods) if (b.p.field !== true && b.p.m.name !== "<init>") for (const t of this.callbackTypes(b.p.m)) if (!this.paired(cf, b.p.m, t)) by.set(t, (by.get(t) ?? new Set()).add(b.p.m.name));
    for (const [t, names] of by) if (names.size > 1)
      this.notes.push(`${this.where(cf)}: ${[...names].join(", ")} each take a function as ${simple(t).replaceAll("$", ".")}, a new Java object at each call; if one of them removes what another was given, say so with --listener ${simple(cf.name)}.<add>=<remove>`);
  }

  /** What was projected and why the rest was not, by `<class>.<name><descriptor>`. */
  private readonly projected = new Set<string>();
  private readonly refused = new Map<string, string>();
  /**
   * Why members the caller asked for are missing, for an error: a name of which nothing was projected, or the one overload a descriptor
   * picks. Where a name has other overloads, a note lists those it lost: one line among many refusals is easily missed.
   */
  requireMembers(cf: ClassFile, names: ReadonlySet<string>): string[] {
    const key = (m: Member): string => `${cf.name}.${m.name}${m.desc}`, state = this.declared.get(cf.name);
    const why = (m: Member): string => `${this.where(cf, m.name)}${m.desc}: ${this.refused.get(key(m)) ?? (state instanceof Unsupported ? state.message
      : (m.access & ACC.PUBLIC) === 0 ? "not public" : OBJECT_METHODS.has(m.name + m.desc) ? "the methods of java.lang.Object are not projected" : m.name === "<init>" ? "an abstract class is not constructed" : "not a member of the generated class")}`;
    return [...names].flatMap(n => {
      const asked = [...cf.methods, ...cf.fields].filter(m => m.name === n || m.name + m.desc === n), lost = asked.filter(m => !this.projected.has(key(m)));
      if (lost.length === asked.length) return lost.map(why);
      for (const m of lost) if (this.refused.has(key(m))) this.notes.push(`--members ${simple(cf.name)}=${n} lacks an overload: ${why(m)}`);
      return [];
    });
  }
  /** Fills every class's `methods`, base first. */
  finish(): void {
    const done = new Map<string, Names>();
    const names = (n: string): Names => {
      let t = done.get(n);
      if (t === undefined) {
        const c = this.pending.get(n);
        if (c === undefined) return { bySignature: new Map(), params: new Map() };
        const up: Names = c.base === undefined ? { bySignature: new Map(), params: new Map() } : names(c.base);
        const own = overloads(c.members, up);
        c.decl.methods = own.methods;
        done.set(n, t = own.names);
      }
      return t;
    };
    for (const n of this.pending.keys()) names(n);
  }

  /** The class of the input `cf` extends in the generated TS: its superclass, else its first interface, if declared (see lowerClass). */
  baseOf(cf: ClassFile): ClassFile | undefined {
    for (const n of [cf.superName, ...cf.interfaces]) {
      if (n === undefined || n === "java/lang/Object") continue;
      const c = this.classes.get(n);
      if (c === undefined || !this.visible(c) || this.metadata.get(n)?.cls !== undefined || (c.access & ACC.ENUM) !== 0) continue;
      if (this.declared.get(n) instanceof Unsupported) continue;
      try { this.declare(c); } catch (e) { if (!(e instanceof Unsupported)) throw e; continue; }
      return c;
    }
    return undefined;
  }
  /** `c` and every class / interface it extends or implements that is in the input. */
  ancestry(c: ClassFile, out = new Set<string>()): Set<string> {
    out.add(c.name);
    for (const n of [c.superName, ...c.interfaces]) {
      const s = n === undefined ? undefined : this.classes.get(n);
      if (s !== undefined && !out.has(s.name)) this.ancestry(s, out);
    }
    return out;
  }

  /** Every method a class has, own first, then inherited from superclasses / interfaces in the input (not overridden). */
  allMethods(cf: ClassFile): Array<{ m: Member; from: ClassFile }> {
    const out: Array<{ m: Member; from: ClassFile }> = [];
    const seen = new Set<string>();
    const visit = (c: ClassFile | undefined): void => {
      if (c === undefined) return;
      for (const m of c.methods) {
        const key = m.name + m.desc;
        if (seen.has(key) || m.name === "<clinit>" || (m.name === "<init>" && c !== cf)) continue;
        seen.add(key);
        out.push({ m, from: c });
      }
      visit(c.superName === undefined ? undefined : this.classes.get(c.superName));
      for (const i of c.interfaces) visit(this.classes.get(i));
    };
    visit(cf);
    return out;
  }

  /** The method of a package-private superclass of `c` that `bridge` makes visible. */
  hidden(c: ClassFile, bridge: Member): Member | undefined {
    for (let s = this.classes.get(c.superName ?? ""); s !== undefined && !this.visible(s); s = this.classes.get(s.superName ?? "")) {
      const m = s.methods.find(x => x.name === bridge.name && x.desc === bridge.desc && (x.access & (ACC.SYNTHETIC | ACC.BRIDGE)) === 0);
      if (m !== undefined) return m;
    }
    return undefined;
  }

  javaMembers(o: Owner): Pending[] {
    const out: Pending[] = [];
    for (const found of this.allMethods(o.cf)) {
      const from = found.from;
      // javac puts a bridge in a public class for each public method of a package-private superclass: the method is that one
      const m = (found.m.access & ACC.BRIDGE) !== 0 ? this.hidden(from, found.m) : found.m;
      if (m === undefined || (m.access & ACC.PUBLIC) === 0 || (m.access & (ACC.SYNTHETIC | ACC.BRIDGE)) !== 0) continue;
      if (from !== o.cf && !this.visible(from)) continue;
      if (from !== o.cf && o.inherited?.has(from.name) === true) continue; // the generated base class has it
      if (m.name === "<init>" && (o.cf.access & (ACC.ABSTRACT | ACC.INTERFACE)) !== 0) continue;
      if (from !== o.cf && (m.access & ACC.STATIC) !== 0) continue; // statics are not inherited through JNI on the subclass
      if (OBJECT_METHODS.has(m.name + m.desc)) continue;
      const isNew = m.name === "<init>";
      const targets = m.desc.endsWith(")Ljava/lang/Object;") ? this.casts.get(`${from.name}.${m.name}`) : undefined;
      for (const cast of targets ?? [undefined]) {
        out.push({ base: isNew ? (this.shims.has(o.cf.name) ? "from" : "init") /* not `init`: the static side must not clash with the abstract class's */ : cast !== undefined && targets!.length > 1 ? `${m.name}As${simple(cast).replace(/.*\$/, "")}` : m.name, m, from,
          where: this.where(o.cf, isNew ? "<init>" : m.name) + `${m.desc}`,
          build: () => this.method(o, m, from, isNew ? "new" : (m.access & ACC.STATIC) !== 0 ? "static" : "virtual", {
            main: o.main || has(m.annotations, MAIN), params: m.paramAnnotations.map(a => ({ km: undefined, annotations: a })),
            result: { km: undefined, annotations: m.annotations }, names: m.paramNames, ...(cast !== undefined ? { cast } : {}) }) });
      }
    }
    this.fields(o, out, () => JAVA);
    return out;
  }

  fields(o: Owner, out: Pending[], nullness: (f: Member) => Nullness): void {
    // a class's own fields, then the constants of the supertypes its generated base class does not carry (TS extends only one)
    const declared = [...this.ancestry(o.cf)].filter(n => n === o.cf.name || o.inherited?.has(n) !== true).flatMap(n => {
      const c = this.classes.get(n)!;
      return c.fields.filter(f => c === o.cf || (f.access & ACC.STATIC) !== 0).map(f => ({ f, c }));
    });
    const seen = new Set<string>();
    for (const { f, c } of declared) {
      if ((f.access & ACC.PUBLIC) === 0 || (f.access & (ACC.SYNTHETIC | ACC.ENUM)) !== 0) continue;
      if (seen.has(f.name)) { this.skipped.push(`${this.where(c, f.name)}: ${this.where(o.cf)} already has a constant of that name`); continue; }
      seen.add(f.name);
      const owner = this.visible(c) ? c.name : o.cf.name;
      const isStatic = (f.access & ACC.STATIC) !== 0;
      const n = nullness(f);
      const fn: Nullness = n.km !== undefined ? n : { km: undefined, annotations: f.annotations };
      const jt = parseFieldType(f.signature ?? f.desc);
      out.push({ base: f.name, m: f, from: o.cf, where: this.where(o.cf, f.name), field: true, build: () => {
        const t = this.type(jt, fn, false, []);
        return { name: f.name, ...(isStatic ? { static: true } : {}), ...(o.main ? { thread: "main" } : {}), params: [], returns: t,
          requires: {}, native: { call: isStatic ? "get-static" : "get", owner, jni: f.name, desc: f.desc, returns: spell(jt) } };
      } });
      if ((f.access & ACC.FINAL) === 0) out.push({ base: "set" + CAP(f.name), m: f, from: o.cf, where: this.where(o.cf, f.name) + " (setter)", field: true, build: () => {
        const t = this.type(jt, fn, true, []);
        return { name: "set" + CAP(f.name), ...(isStatic ? { static: true } : {}), ...(o.main ? { thread: "main" } : {}),
          params: [{ name: "value", type: t, native: this.paramNative(jt, t) }], returns: "void", requires: {},
          native: { call: isStatic ? "put-static" : "put", owner, jni: f.name, desc: f.desc, returns: "V" } };
      } });
    }
  }

  kotlinMembers(o: Owner): Pending[] {
    const km = o.km!;
    const out: Pending[] = [];
    const used = new Set<string>(); // JVM methods the metadata accounts for
    const byJvm = (sig: KmJvmSig | undefined, kname: string, cf: ClassFile, params: JvmParams): Member | undefined => jvmMember(cf.methods, sig, kname, params);
    const fnMember = (f: KmFunction, cf: ClassFile, call: "virtual" | "static" | "companion", via: string | undefined): void => {
      const m = byJvm(f.jvm, f.name, cf, jvmParams(f));
      if (m !== undefined) used.add(cf.name + "." + m.name + m.desc);
      if (f.visibility !== "public") { this.skipped.push(`${this.where(cf, f.name)}: Kotlin ${f.visibility}`); return; }
      if (f.receiver) { this.skipped.push(`${this.where(cf, f.name)}: an extension function (receiver)`); return; }
      if (f.typeParams > 0) { this.skipped.push(`${this.where(cf, f.name)}: a generic function`); return; }
      if (m === undefined) {
        this.skipped.push(`${this.where(cf, f.name)}: no JVM method matches the Kotlin function (${f.jvm?.desc !== undefined ? `no ${f.jvm.desc}` : "no descriptor in the metadata, and not exactly one method of that name and arity"})`);
        return;
      }
      out.push({ base: f.name, m, from: cf, where: this.where(o.cf, f.name), build: () => this.method(o, m, cf, (m.access & ACC.STATIC) !== 0 && call === "companion" ? "static" : call, {
        main: o.main || has(m.annotations, MAIN), params: f.params.map(p => ({ km: p.type, annotations: [] })), result: { km: f.returns, annotations: [] },
        suspend: f.suspend ? f.returns : undefined, names: f.params.map(p => p.name), via }) });
    };
    const propMember = (p: KmProperty, cf: ClassFile, call: "virtual" | "companion", via: string | undefined): void => {
      const getter = byJvm(p.getter, "get" + CAP(p.name), cf, p.receiver ? [undefined] : []);
      const setter = p.isVar ? byJvm(p.setter, "set" + CAP(p.name), cf, p.receiver ? [undefined, p.returns] : [p.returns]) : undefined;
      for (const m of [getter, setter]) if (m !== undefined) used.add(cf.name + "." + m.name + m.desc);
      if (p.visibility !== "public") { this.skipped.push(`${this.where(cf, p.name)}: Kotlin ${p.visibility}`); return; }
      if (p.receiver || p.typeParams > 0) { this.skipped.push(`${this.where(cf, p.name)}: an extension / generic property`); return; }
      if (getter !== undefined) {
        out.push({ base: p.name, m: getter, from: cf, where: this.where(o.cf, p.name), build: () => this.method(o, getter, cf, (getter.access & ACC.STATIC) !== 0 ? "static" : call, {
          main: o.main || has(getter.annotations, MAIN), params: [], result: { km: p.returns, annotations: [] }, via }) });
      } else this.skipped.push(`${this.where(cf, p.name)}: no getter (a field-only or const property)`);
      if (setter === undefined) return;
      out.push({ base: "set" + CAP(p.name), m: setter, from: cf, where: this.where(o.cf, p.name) + " (setter)", build: () => this.method(o, setter, cf, (setter.access & ACC.STATIC) !== 0 ? "static" : call, {
        main: o.main || has(setter.annotations, MAIN), params: [{ km: p.returns, annotations: [] }], result: { km: undefined, annotations: [] },
        names: ["value"], via }) });
    };
    for (const c of km.constructors) {
      const m = byJvm(c.jvm ?? { name: "<init>", desc: undefined }, "<init>", o.cf, c.params.map(p => p.type));
      if (m !== undefined) used.add(o.cf.name + "." + m.name + m.desc);
      if (km.kind !== "class" || c.visibility !== "public" || m === undefined || (o.cf.access & ACC.ABSTRACT) !== 0) continue;
      out.push({ base: "init", m, from: o.cf, where: this.where(o.cf, "<init>"), build: () => this.method(o, m, o.cf, "new", {
        main: o.main, params: c.params.map(p => ({ km: p.type, annotations: [] })), result: { km: undefined, annotations: [] }, names: c.params.map(p => p.name) }) });
    }
    // a Kotlin `object`: its members are called on its INSTANCE (static methods of the TS class)
    const self = km.kind === "object" ? o.cf.fields.find(f => f.name === "INSTANCE" && (f.access & ACC.STATIC) !== 0) : undefined;
    if (km.kind === "object" && self === undefined) this.skipped.push(`${this.where(o.cf)}: a Kotlin object without its INSTANCE field`);
    for (const f of km.functions) fnMember(f, o.cf, self !== undefined ? "companion" : "virtual", self?.name);
    for (const p of km.properties) propMember(p, o.cf, self !== undefined ? "companion" : "virtual", self?.name);
    // the companion object: its members are static methods of the class, called on the static field holding it
    if (km.companion !== undefined) {
      const ccf = this.classes.get(`${o.cf.name}$${km.companion}`);
      const field = o.cf.fields.find(f => f.name === km.companion && (f.access & ACC.STATIC) !== 0);
      const cmd = ccf === undefined ? undefined : this.metadata.get(ccf.name)?.cls;
      if (ccf === undefined || field === undefined || cmd === undefined) this.skipped.push(`${this.where(o.cf, km.companion)}: companion object not found (class, field or metadata missing)`);
      else {
        for (const f of cmd.functions) fnMember(f, ccf, "companion", field.name);
        for (const p of cmd.properties) propMember(p, ccf, "companion", field.name);
        this.declared.set(ccf.name, new Unsupported("a companion object (its members are static methods of the outer class)"));
      }
    }
    for (const m of o.cf.methods) {
      if ((m.access & ACC.PUBLIC) === 0 || (m.access & (ACC.SYNTHETIC | ACC.BRIDGE)) !== 0 || m.name === "<clinit>") continue;
      if (used.has(o.cf.name + "." + m.name + m.desc) || OBJECT_METHODS.has(m.name + m.desc)) continue;
      this.skipped.push(`${this.where(o.cf, m.name)}${m.desc}: not described by the class's Kotlin metadata`);
    }
    return out;
  }

  /** One IR method of the JVM method `m` (declared in `from`). */
  method(o: Owner, m: Member, from: ClassFile, call: "new" | "static" | "virtual" | "companion", info: MethodInfo): Record<string, unknown> {
    const mt = parseMethodType(m.signature ?? m.desc);
    if (mt.typeParams.length > 0) throw new Unsupported(`generic method <${mt.typeParams.join(", ")}>`);
    let params = fullParams(m, mt.params);
    let returns = mt.returns;
    if (info.suspend !== undefined) {
      const last = params[params.length - 1];
      if (last?.k !== "class" || last.name !== CONTINUATION) throw new Unsupported("a suspend function without its Continuation parameter");
      params = params.slice(0, -1);
      returns = kmJvm(info.suspend);
    }
    const declared = returns;
    // a declared cast (`--cast Context.getSystemService=android.os.PowerManager`): the Object result is projected as the target
    // class; the JNI call keeps the Object descriptor and the bridge checks the instance before it hands out the handle
    const cast = info.cast;
    if (cast !== undefined) returns = { k: "class", name: cast, args: [] };
    // javac drops synthetic / implicit leading parameters from the parameter annotations of an inner class constructor
    if (info.params.length > params.length)
      throw new Unsupported("parameter metadata does not match the descriptor");
    const offset = params.length - info.params.length;
    const unnamed = Math.max(0, params.length - (info.names?.length ?? 0)); // so do Kotlin's names; MethodParameters has them all
    const names = ScopeNamer.parameters(params.map((_, i) => info.names?.[i - unnamed]), "p");
    const irParams = params.map((p, i) => {
      const n = info.params[i - offset] ?? JAVA;
      let t = this.type(p, n, true, []);
      if (p.k === "class" && typeof t === "object" && "callback" in t && this.paired(o.cf, m, p.name)) t = this.listenerHandle(this.classes.get(p.name)!);
      return { name: names[i]!, type: t, native: this.paramNative(p, t) };
    });
    const irReturns = call === "new" ? { ref: o.name } : this.type(returns, info.result, false, []);
    const isStatic = call === "new" || call === "static" || call === "companion";
    return { name: "", ...(isStatic ? { static: true } : {}), ...(info.main ? { thread: "main" } : {}), ...(info.suspend !== undefined ? { async: true } : {}),
      params: irParams, returns: irReturns, requires: {},
      native: { call, owner: from.name, jni: m.name, desc: m.desc, returns: call === "new" ? `L${o.cf.name};` : spell(declared),
        ...(cast !== undefined ? { cast } : {}),
        ...(info.via !== undefined && call === "companion" ? { via: info.via, viaClass: o.cf.name } : {}), ...(info.suspend !== undefined ? { suspend: true } : {}) } };
  }

  /** Builds the pending members, refusing what does not lower. */
  build(pending: readonly Pending[]): Built[] {
    const built: Built[] = [];
    for (const p of pending) {
      const key = `${p.from.name}.${p.m.name}${p.m.desc}`;
      try { built.push({ p, m: p.build!() }); this.projected.add(key); } catch (e) {
        skipUnsupported(this.skipped, p.where, e);
        this.refused.set(key, (e as Error).message);
      }
    }
    return built;
  }

  /** A Kotlin file facade (k = 2 / 5): its public static methods are top-level functions. */
  facade(cf: ClassFile, pkg: KmPackage): void {
    // every class's IR name is reserved (a class may be declared later, when something refers to it)
    const taken = new Set([...this.irName.values(), ...this.decls.map(d => (d as { name: string }).name)]);
    for (const f of pkg.functions) {
      const where = this.where(cf, f.name);
      if (f.visibility !== "public") { this.skipped.push(`${where}: Kotlin ${f.visibility}`); continue; }
      if (f.receiver || f.typeParams > 0) { this.skipped.push(`${where}: an extension / generic function`); continue; }
      const m = jvmMember(cf.methods.filter(x => (x.access & ACC.STATIC) !== 0), f.jvm, f.name, jvmParams(f));
      if (m === undefined) { this.skipped.push(`${where}: no JVM method, or no single one, matches the Kotlin function`); continue; }
      const owner: Owner = { cf, name: this.irName.get(cf.name) ?? simple(cf.name), km: undefined, main: false };
      try {
        const lowered = this.method(owner, m, cf, "static", { main: has(m.annotations, MAIN), params: f.params.map(p => ({ km: p.type, annotations: [] })),
          result: { km: f.returns, annotations: [] }, suspend: f.suspend ? f.returns : undefined, names: f.params.map(p => p.name) });
        let name = safe(f.name);
        if (taken.has(name)) name = `${owner.name}_${name}`;
        if (taken.has(name)) { this.skipped.push(`${where}: the name ${name} is taken`); continue; }
        taken.add(name);
        const { static: _s, ...rest } = lowered;
        this.decls.push({ kind: "function", ...rest, name, requires: { jvmClasses: [cf.name] } });
        this.projected.add(`${cf.name}.${m.name}${m.desc}`);
      } catch (e) {
        skipUnsupported(this.skipped, where, e);
        this.refused.set(`${cf.name}.${m.name}${m.desc}`, (e as Error).message);
      }
    }
    for (const p of pkg.properties) this.skipped.push(`${this.where(cf, p.name)}: a top-level property (call its getter function instead)`);
  }

  run(): void {
    for (const cf of this.classes.values()) {
      if (!this.visible(cf)) continue;
      const md = this.metadata.get(cf.name);
      if (md?.pkg !== undefined) { this.facade(cf, md.pkg); continue; }
      if (md !== undefined && md.kind !== 1) continue;
      if (md?.cls?.kind === "companion object" || md?.cls?.kind === "annotation class") continue;
      if (cf.name.startsWith("kotlin/")) continue; // the Kotlin standard library is not an API of the input
      if (isShimListener(cf.name)) continue; // a woven shim's Listener is only ever the shim constructor's callback
      try { this.declare(cf); } catch (e) { if (!(e instanceof Unsupported)) throw e; }
    }
  }
}

/** The names a class and its bases gave: by signature (an override keeps its base's name), and each name's parameters. */
interface Names {
  readonly bySignature: ReadonlyMap<string, string>;
  readonly params: ReadonlyMap<string, readonly string[]>;
}
/**
 * Names overloads apart. A TS subclass must stay assignable to its base, so a name a base gave is reused only by the same signature
 * or one whose parameters are a leading part of it; and a derived name never takes another method's own.
 */
function overloads(built: readonly Built[], base: Names): { methods: unknown[]; names: Names } {
  const groups = new Map<string, Built[]>();
  for (const b of built) groups.set(b.p.base, [...(groups.get(b.p.base) ?? []), b]);
  for (const group of groups.values()) group.sort((a, b) => parseArity(a.p) - parseArity(b.p) || compareLex(a.p.m.desc, b.p.m.desc));
  const side = (b: Built): string => b.m.static === true ? "static " : "";
  const params = (p: Pending): string[] => p.field ? (p.base.startsWith("set") ? [p.m.desc] : []) : parseMethodType(p.m.desc).params.map(descriptorOf);
  // the runtime Handle's members are not for the generated class: a Java `close()` is `close_()`
  const lease = (b: Built, n: string): boolean => n === "close" || n === "handle" || (b.m.static !== true && LEASE_MEMBERS.has(n));
  const own = (b: Built): string => lease(b, b.p.base) ? `${b.p.base}_` : safe(b.p.base);
  const owned = new Set([...groups.values()].flatMap(g => g.map(own)));
  const taken = new Set<string>();
  const named = new Map<Built, string>();
  const signature = (b: Built): string => `${side(b)}${b.p.base}(${params(b.p).join("")})`;
  const take = (b: Built, name: string): void => { named.set(b, name); taken.add(name); };
  for (const group of groups.values()) for (const b of group) {
    const inherited = base.bySignature.get(signature(b));
    if (inherited !== undefined && !taken.has(inherited)) take(b, inherited);
  }
  const fits = (b: Built, name: string): boolean => {
    const up = base.params.get(side(b) + name);
    return up === undefined || params(b.p).every((p, i) => p === up[i]);
  };
  for (const group of groups.values()) group.forEach((b, i) => {
    if (named.has(b)) return;
    const mine = own(b);
    // the first overload has the plain name, unless a base class has it for other parameters
    let name = i === 0 && fits(b, mine) ? mine : mine + (b.p.field ? "Field" : overloadSuffix(b.p.m.desc));
    if (!isIdent(name)) name = `${name}_`;
    for (let k = 2; taken.has(name) || lease(b, name) || !fits(b, name) || (name !== mine && owned.has(name)); k++) name = `${mine}_${k}`;
    take(b, name);
  });
  const names = { bySignature: new Map(base.bySignature), params: new Map(base.params) };
  const methods: unknown[] = [];
  for (const group of groups.values()) for (const b of group) {
    const name = named.get(b)!;
    names.bySignature.set(signature(b), name);
    names.params.set(side(b) + name, params(b.p));
    methods.push({ ...b.m, name });
  }
  return { methods, names };
}

interface MethodInfo {
  readonly main: boolean;
  readonly params: readonly Nullness[];
  readonly result: Nullness;
  /** The Kotlin result of a `suspend` function. */
  readonly suspend?: KmType | undefined;
  readonly names?: readonly string[] | undefined;
  readonly via?: string | undefined;
  /** `--cast`: the class an Object result is checked against and projected as. */
  readonly cast?: string | undefined;
}
interface Pending {
  readonly base: string;
  readonly m: Member;
  readonly from: ClassFile;
  readonly where: string;
  readonly field?: boolean;
  readonly build?: () => Record<string, unknown>;
}
interface Built { readonly p: Pending; readonly m: Record<string, unknown> }
const parseArity = (p: Pending): number => (p.field ? (p.base.startsWith("set") ? 1 : 0) : parseMethodType(p.m.desc).params.length);
export function overloadSuffix(desc: string): string {
  const name = (t: JType): string => t.k === "prim" ? PRIM_NAME[t.d] ?? "Void" : t.k === "array" ? name(t.of) + "Array" : t.k === "class" ? simple(t.name).replace(/.*\$/, "") : "Object";
  const ps = parseMethodType(desc).params;
  return ps.length === 0 ? "NoArgs" : ps.map(name).join("");
}

/**
 * The parameters the VM reads, as the generic signature spells them. A constructor's Signature may leave out the leading ones the
 * compiler added (an inner class's outer object); the descriptor has them.
 */
function fullParams(m: Member, spelled: readonly JType[]): JType[] {
  if (m.signature === undefined) return [...spelled];
  const erased = parseMethodType(m.desc).params;
  const hidden = erased.length - spelled.length;
  const same = (p: JType, e: JType): boolean =>
    p.k === "tvar" ? e.k === "class" : p.k === "array" && e.k === "array" ? same(p.of, e.of) : descriptorOf(p) === descriptorOf(e);
  if (hidden < 0 || (hidden > 0 && m.name !== "<init>") || !spelled.every((p, i) => same(p, erased[hidden + i]!))) throw new Unsupported("the generic signature does not match the descriptor");
  return [...erased.slice(0, hidden), ...spelled];
}

/** Lowers the class files of one input; `module` names the generated module (an identifier). `wanted`: members by class (internal name) that have to be projected. */
export function lowerJvm(classes: readonly ClassFile[], module: string, casts: ReadonlyMap<string, readonly string[]> = new Map(),
  shims: ReadonlyMap<string, readonly string[]> = new Map(), listeners: readonly ListenerPair[] = [], wanted: ReadonlyMap<string, ReadonlySet<string>> = new Map()): Lowered {
  if (!isIdent(module)) throw new IrError(`bindgen android: --module "${module}" is not an identifier`);
  const l = new Lowerer(module, classes, casts, shims);
  for (const [k, targets] of casts) for (const target of targets) {
    if (!l.classes.has(target)) throw new IrError(`bindgen android: --cast ${k.replace(/\//g, ".")}=${target.replace(/\//g, ".")}: the target class is not in the input`);
  }
  for (const p of listeners) l.pair(p);
  l.run();
  l.finish();
  const lost = [...wanted].flatMap(([owner, names]) => l.requireMembers(l.classes.get(owner)!, names));
  if (lost.length > 0) throw new IrError(`bindgen android: --members names what cannot be projected:\n${lost.map(s => "  " + s).join("\n")}`);
  return { ...projection("android", module, l.decls, l.skipped), notes: [...new Set(l.notes)] };
}
