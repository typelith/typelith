// The native side of a `lith bindgen android` projection: `<Module>.gen.jni.json`, the JNI call table
// lith-core's generic `Call*MethodA` dispatcher (android) reads, paired with the `.gen.ts` emit-ts.ts writes from the same
// closure. Methods are keyed by the content-addressed method id of transport.ts ("<module>:<Class>.<method>"), so the
// dispatcher needs no generated native code: per call it looks the id up, reads the Bincode-LE request into a `jvalue[]`
// by `args` (the instance first, by `self`), calls the `Call<R>MethodA` / `CallStatic<R>MethodA` / `NewObjectA` /
// `Get<R>Field` … slot the descriptor's result selects (`companion`: on the object in the static field `via` of `viaClass` —
// a Kotlin companion or `object` INSTANCE) (jclass GlobalRef + jmethodID / jfieldID cached on first use; every
// class it touches is listed in `classes`, resolved once on a thread with the app class loader), and writes the result by
// `returns`. A thrown Java exception is a PlatformError (SecurityException → PERMISSION_DENIED, else INTERNAL with the
// exception's class and message). `thread: "main"` runs on the Looper main thread, `suspend` passes a Continuation built
// by the Proxy handler and replies when it resumes (COROUTINE_SUSPENDED otherwise means "later").
//
// A conversion (`conv`) between a wire value and a JVM value:
//   { "prim": "Z|B|C|S|I|J|F|D" }       a primitive jvalue          { "box": "Z|…|D" }   java.lang.Integer etc.
//   "string" / "charSequence"          java.lang.String (a CharSequence result is read with toString())
//   "bytes"                            byte[]                      { "opt": conv }      null ⇄ None
//   { "array": "<elem descriptor>", "of": conv }   a Java array    { "list": "<class to build>", "of": conv }  List / Set
//   { "map": "<class to build>", "key": conv, "value": conv }      { "handle": "<class>" }  a GlobalRef in the handle table
//   { "enum": "<class>", "cases": [field…] }   wire tag = ordinal  "void"
//   { "proxy": "<interface>", "method": "<name>", "desc": "<descriptor>", "params": [conv…] }   a callback id answered by
//     the one InvocationHandler (java.lang.reflect.Proxy): the listener's arguments are written by `params` and sent to the
//     registered callback; other methods of the interface (equals / hashCode / toString) are answered by the handler.
import type { Closure } from "../closure.ts";
import { IrError, declOf, type Decl, type Fn, type Native, type Type } from "../ir.ts";
import { parseFieldType, type JType } from "../../util/jvm-signature.ts";

type Conv = string | { readonly [k: string]: unknown };

const BOXED: Readonly<Record<string, string>> = { "java/lang/Boolean": "Z", "java/lang/Byte": "B", "java/lang/Character": "C",
  "java/lang/Short": "S", "java/lang/Integer": "I", "java/lang/Long": "J", "java/lang/Float": "F", "java/lang/Double": "D" };
/** The class built for an argument declared as an interface; a concrete class (jvm-lower.ts takes only java.util's own) is built as itself. */
const BUILT: Readonly<Record<string, string>> = { "java/util/List": "java/util/ArrayList", "java/util/Collection": "java/util/ArrayList",
  "java/util/Set": "java/util/LinkedHashSet", "java/util/Map": "java/util/LinkedHashMap" };

function str(n: Native, key: string, at: string): string {
  const v = n[key];
  if (typeof v !== "string") throw new IrError(`${at}: native.${key} missing (not a jvm-lowered declaration)`);
  return v;
}
function erased(t: JType): string {
  return t.k === "prim" ? t.d : t.k === "array" ? "[" + erased(t.of) : t.k === "class" ? `L${t.name};` : "Ljava/lang/Object;";
}

class JniEmitter {
  readonly closure: Closure;
  readonly classes = new Set<string>(["java/lang/String"]);
  constructor(closure: Closure) { this.closure = closure; }

  decl(name: string): Decl { return declOf(this.closure.ir, name); }

  conv(t: Type, j: JType, native: Native, at: string): Conv {
    switch (t.kind) {
      case "void": return "void";
      case "scalar":
        if (j.k === "prim") return { prim: j.d };
        if (j.k === "class" && BOXED[j.name] !== undefined) { this.classes.add(j.name); return { box: BOXED[j.name] }; }
        break;
      case "string":
        if (j.k === "class" && j.name === "java/lang/String") return "string";
        if (j.k === "class" && j.name === "java/lang/CharSequence") return "charSequence";
        break;
      case "bytes": if (j.k === "array" && j.of.k === "prim" && j.of.d === "B") return "bytes"; break;
      case "attachment": break;
      case "opt": return { opt: this.conv(t.of, j, native, at) };
      case "array": {
        if (j.k === "array") return { array: erased(j.of), of: this.conv(t.of, j.of, {}, at) };
        const a = j.k === "class" ? j.args[0] : undefined;
        if (j.k === "class" && a !== undefined && a.k !== "any") {
          const impl = BUILT[j.name] ?? j.name;
          this.classes.add(impl);
          return { list: impl, of: this.conv(t.of, a.type, {}, at) };
        }
        break;
      }
      case "map": {
        const [k, v] = j.k === "class" ? j.args : [];
        if (j.k === "class" && k !== undefined && v !== undefined && k.k !== "any" && v.k !== "any") {
          const impl = BUILT[j.name] ?? j.name;
          this.classes.add(impl);
          return { map: impl, key: this.conv(t.key, k.type, {}, at), value: this.conv(t.value, v.type, {}, at) };
        }
        break;
      }
      case "ref": {
        const d = this.decl(t.name);
        const cls = str(d.native, "jni", d.name);
        this.classes.add(cls);
        if (d.kind === "class") return { handle: cls };
        if (d.kind === "enum") return { enum: cls, cases: d.cases.map(c => str(c.native, "jni", `${d.name}.${c.name}`)) };
        break;
      }
      case "callback": {
        if (j.k !== "class") break;
        this.classes.add(j.name);
        return { proxy: j.name, method: str(native, "method", at), desc: str(native, "methodDesc", at),
          params: t.params.map(p => this.conv(p.type, parseFieldType(str(p.native, "jni", `${at}(${p.name})`)), p.native, `${at}(${p.name})`)) };
      }
    }
    throw new IrError(`${at}: no JNI conversion between ${t.kind} and ${erased(j)}`);
  }

  entry(id: string, f: Fn, self: Extract<Decl, { kind: "class" }> | undefined): Record<string, unknown> {
    const n = f.native;
    const owner = str(n, "owner", id);
    this.classes.add(owner);
    const call = str(n, "call", id);
    const e: Record<string, unknown> = { call, class: owner, name: str(n, "jni", id), desc: str(n, "desc", id), thread: f.thread };
    if (typeof n.via === "string") { e.via = n.via; e.viaClass = str(n, "viaClass", id); this.classes.add(e.viaClass as string); }
    if (n.suspend === true) e.suspend = true;
    if (self !== undefined && call !== "new" && call !== "static" && call !== "companion" && call !== "get-static" && call !== "put-static") {
      const cls = str(self.native, "jni", self.name);
      this.classes.add(cls);
      e.self = { handle: cls };
    }
    e.args = f.params.map(p => this.conv(p.type, parseFieldType(str(p.native, "jni", `${id}(${p.name})`)), p.native, `${id}(${p.name})`));
    e.returns = this.conv(f.returns, parseFieldType(str(n, "returns", id)), {}, `${id} result`);
    // a `--cast` result: the bridge checks the object against the class before handing out the handle
    if (typeof n.cast === "string") e.returns = castHandle(e.returns, id);
    return e;
  }
}

function castHandle(c: unknown, id: string): unknown {
  const o = c as Record<string, unknown>;
  if (typeof o === "object" && o !== null && "opt" in o) return { opt: castHandle(o.opt, id) };
  if (typeof o === "object" && o !== null && "handle" in o) return { ...o, cast: true };
  throw new IrError(`${id}: a --cast result is a class handle`);
}

/** The `<Module>.gen.jni.json` text of a closure lowered by jvm-lower.ts (deterministic: ids and classes sorted). */
export function emitJni(closure: Closure, roots: readonly string[]): string {
  const e = new JniEmitter(closure);
  const module = closure.ir.module;
  const methods: Record<string, unknown> = {};
  const add = (id: string, entry: Record<string, unknown>): void => { methods[id] = entry; };
  for (const d of closure.decls) {
    if (d.kind === "class") for (const m of d.methods) add(`${module}:${d.name}.${m.name}`, e.entry(`${module}:${d.name}.${m.name}`, m, d));
    else if (d.kind === "function") add(`${module}:${d.name}`, e.entry(`${module}:${d.name}`, d, undefined));
    else if (d.kind === "enum") { e.classes.add(str(d.native, "jni", d.name)); if (d.methods.length > 0) throw new IrError(`${d.name}: enum members have no JNI form`); }
    else throw new IrError(`${d.name}: a value struct has no JNI form (jvm-lower.ts never makes one)`);
  }
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(methods).sort()) sorted[k] = methods[k];
  return JSON.stringify({ version: 1, module, roots, classes: [...e.classes].sort(), methods: sorted }, null, 2) + "\n";
}

/**
 * The `<name>.jni.gen.ts` module beside the `.gen.ts`: the same table text as a TS string, so a program hands
 * it to @typelith/bindgen-android's `AndroidTransport` without reading a file at run time (a `.json` is no asset import).
 */
export function emitJniModule(table: string, module: string): string {
  return `// SPDX-License-Identifier: MIT\n// Generated by \`lith bindgen android\`: the JNI call table of module ${module}, the text of ${module}.gen.jni.json.\n` +
    `// Do not edit: re-run lith bindgen. Pass it to @typelith/bindgen-android's AndroidTransport.\n` +
    `export const JNI_TABLE: string = ${JSON.stringify(table)};\n`;
}
