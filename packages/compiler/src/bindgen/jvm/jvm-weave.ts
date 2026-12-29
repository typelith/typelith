// `lith bindgen android --weave <abstract class>`: an abstract class cannot be implemented from TS, so the driver weaves
// a forwarding subclass `lith.callbacks.Lith_<owner>` (driver/packaging/mobile.ts callbackSources: javac + d8 into the firmware dex) whose
// constructor takes the nested interface `Lith_<owner>$Listener` (one method per abstract method of the owner). This module makes
// bindgen see that very subclass: it synthesizes the two class files (the shapes callbackSources writes), so the generated TS has
// `Lith_<owner>.from(listener)` — a handle that is a `<owner>` — and the module's `requires.abstractCallbacks` lists what to weave.
import { ACC, parseMethodType, type ClassFile, type Member } from "./jvm-class.ts";
import { compareLex } from "../../hir/ids.ts";

const PKG = "lith/callbacks/";

/** The woven subclass of `owner` (internal name): the single spelling shared with driver/packaging/mobile.ts. */
export function shimClassName(owner: string): string {
  return "Lith_" + owner.replaceAll("_", "_1").replaceAll("/", "_").replaceAll("$", "_2");
}
export const isShimListener = (name: string): boolean => name.startsWith(PKG) && /\$Listener\d*$/.test(name);

const member = (access: number, name: string, desc: string): Member => ({ access, name, desc, signature: undefined, annotations: [], paramAnnotations: [],
  constant: undefined, exceptions: [], paramNames: undefined });

export interface Woven {
  /** The synthesized class files (shim + its Listener interface). */
  readonly classes: readonly ClassFile[];
  /** `owner#method(desc)V` per abstract method: the module's `requires.abstractCallbacks`. */
  readonly specs: readonly string[];
  /** The shim's internal name. */
  readonly shim: string;
}

export const simple = (internal: string): string => internal.slice(internal.lastIndexOf("/") + 1);
export function matchingClasses(classes: readonly ClassFile[], ownerSpec: string): ClassFile[] {
  const internal = ownerSpec.replaceAll(".", "/");
  return classes.filter(c => c.name === internal || simple(c.name) === ownerSpec);
}

/**
 * `ownerSpec`: `Class` (an abstract class: every abstract method is woven) or `Class#name,name` (those methods, every overload: the
 * way to listen to a concrete callback class such as `ConnectivityManager$NetworkCallback`, whose methods are empty overridable
 * hooks; an abstract method not listed is refused: the shim would not compile). All woven methods are public, non-final, non-static
 * and return void (a listener answers nothing).
 */
export function weave(classes: readonly ClassFile[], ownerSpec: string): Woven {
  const hash = ownerSpec.indexOf("#");
  const names = hash < 0 ? undefined : ownerSpec.slice(hash + 1).split(",").filter(n => n !== "");
  if (names?.length === 0) throw new Error(`--weave ${ownerSpec}: no method names after #`);
  ownerSpec = hash < 0 ? ownerSpec : ownerSpec.slice(0, hash);
  const hits = matchingClasses(classes, ownerSpec);
  if (hits.length !== 1) throw new Error(`--weave ${ownerSpec}: ${hits.length === 0 ? "no such class in the input" : "several classes of that name, give the full name"}`);
  const owner = hits[0]!;
  const isIface = (owner.access & ACC.INTERFACE) !== 0;
  if (isIface && names === undefined) throw new Error(`--weave ${ownerSpec}: an interface (name the methods to forward: ${ownerSpec}#method,…)`);
  if (!isIface && names === undefined && (owner.access & ACC.ABSTRACT) === 0) throw new Error(`--weave ${ownerSpec}: not an abstract class (name the methods to forward: ${ownerSpec}#method,…)`);
  const abstract: Member[] = [];
  const stubs: Member[] = [];
  const seen = new Set<string>();
  const hierarchy: ClassFile[] = [owner];
  // the whole superclass chain first: an implementation there wins over an interface's abstract declaration of it
  for (let c = owner; c.superName !== undefined;) {
    const sup = classes.find(x => x.name === c.superName);
    if (sup === undefined) break;
    hierarchy.push(c = sup);
  }
  for (let i = 0; i < hierarchy.length; i++) {
    for (const iface of hierarchy[i]!.interfaces) {
      const ic = classes.find(x => x.name === iface);
      if (ic !== undefined && !hierarchy.includes(ic)) hierarchy.push(ic);
    }
  }
  for (const c of hierarchy) {
    for (const m of c.methods) {
      const key = m.name + m.desc;
      if (seen.has(key)) continue;
      seen.add(key);
      const open = (m.access & (ACC.PUBLIC | ACC.PROTECTED)) !== 0 && (m.access & (ACC.FINAL | ACC.STATIC)) === 0 && m.name !== "<init>" && m.name !== "<clinit>";
      if (names === undefined ? (m.access & ACC.ABSTRACT) !== 0 && open : open && names.includes(m.name)) abstract.push(m);
      else if (names !== undefined && (m.access & ACC.ABSTRACT) !== 0 && open && !names.includes(m.name)) {
        if (isIface) stubs.push(m);
        else throw new Error(`--weave ${ownerSpec}: the abstract method ${m.name}${m.desc} is not listed (the woven shim would not compile)`);
      }
    }
  }
  for (const n of names ?? []) if (!abstract.some(m => m.name === n)) throw new Error(`--weave ${ownerSpec}: no overridable method ${n}`);
  if (abstract.length === 0) throw new Error(`--weave ${ownerSpec}: no abstract methods`);
  for (const m of [...abstract, ...stubs]) {
    if (!m.desc.endsWith(")V")) throw new Error(`--weave ${ownerSpec}: ${m.name}${m.desc} returns a value (a woven listener answers nothing)`);
    if ((m.access & ACC.PUBLIC) === 0) throw new Error(`--weave ${ownerSpec}: ${m.name} is protected (callbackSources overrides it public; weave it by hand)`);
    parseMethodType(m.desc);
  }
  // the shim's constructor calls the parent's implicitly, from another package (an inner class has no `()V`: it takes its outer)
  if (!isIface) {
    const at = `--weave ${ownerSpec}: ${owner.name.replaceAll("/", ".")}`;
    if ((owner.access & ACC.FINAL) !== 0) throw new Error(`${at} is final (the shim is a subclass)`);
    if (!owner.methods.some(m => m.name === "<init>" && m.desc === "()V" && (m.access & (ACC.PUBLIC | ACC.PROTECTED)) !== 0)) {
      const access = (m: Member): string => (m.access & ACC.PUBLIC) !== 0 ? "public" : (m.access & ACC.PROTECTED) !== 0 ? "protected" : (m.access & ACC.PRIVATE) !== 0 ? "private" : "package-private";
      const has = owner.methods.filter(m => m.name === "<init>").map(m => `${access(m)} ${m.desc.slice(0, -1)}`);
      throw new Error(`${at} has no public or protected constructor without arguments, which the shim calls (it has: ${has.join(", ") || "none"})`);
    }
  }
  // the order is the specs' sorted order: driver/packaging/mobile.ts callbackSources numbers the per-method listeners the same way
  const sep = isIface ? "@" : "#";
  const specs = abstract.map(m => ({ m, spec: `${owner.name}${sep}${m.name}${m.desc}` })).sort((a, b) => compareLex(a.spec, b.spec));
  const stubSpecs = stubs.map(m => `${owner.name}~${m.name}${m.desc}`).sort();
  const name = PKG + shimClassName(owner.name);
  // one method: `Listener`; several: one single-method interface per method (`Listener0` …), the constructor takes them all, so each is a
  // TS function (a multi-method interface is not a callback)
  const listeners = specs.length === 1 ? [{ simple: "Listener", ...specs[0]! }] : specs.map((s, i) => ({ simple: `Listener${i}`, ...s }));
  const nested = listeners.map(l => ({ name: `${name}$${l.simple}`, outer: name, simple: l.simple, access: ACC.PUBLIC | ACC.STATIC | ACC.INTERFACE | ACC.ABSTRACT }));
  const shim: ClassFile = { major: 52, access: ACC.PUBLIC | ACC.FINAL, name, superName: isIface ? "java/lang/Object" : owner.name, interfaces: isIface ? [owner.name] : [], signature: undefined, fields: [],
    methods: [member(ACC.PUBLIC, "<init>", `(${nested.map(n => `L${n.name};`).join("")})V`)], annotations: [], inner: nested };
  const ifaces = listeners.map((l, i): ClassFile => ({ major: 52, access: ACC.PUBLIC | ACC.INTERFACE | ACC.ABSTRACT, name: nested[i]!.name, superName: "java/lang/Object",
    interfaces: [], signature: undefined, fields: [], methods: [member(ACC.PUBLIC | ACC.ABSTRACT, l.m.name, l.m.desc)], annotations: [], inner: [nested[i]!] }));
  return { classes: [shim, ...ifaces], specs: [...specs.map(s => s.spec), ...stubSpecs], shim: name };
}
