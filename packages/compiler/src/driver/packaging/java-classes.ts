// The classes that a program for Android makes with `extend` of `jni` (lith:ffi). Android takes no new classes at run time, so the build
// has to write them, and can do so only for a definition that is written out at the call.
//
// What is known first, and here: the checker has bound the callee to the member of `JavaClass` and given its receiver the name of the Java
// class as a type argument, and the sealed TIR keeps both, with the definition as nodes.
import { descriptorOf, extensionClass, extensionName, typeOf, valueType, type Extension } from "./jni-class.gen.ts";
import { computeLineStartsUtf8, resolveRawDiag, type FrontendDiag } from "../../fe/diag.ts";
import type { FrontendSuccessOutput } from "../../fe/session-types.ts";
import { asNodeId, asStrId, isLibraryModule, makeDefKey, makeModuleKey, type DefKey, type LocalTypeId, type NodeId } from "../../hir/ids.ts";
import { HK_ARRAY_LIT, HK_LIT_STR, HK_OBJECT_LIT, HK_OBJ_PROP, HK_PROP, TK_CALL, TK_OBJ_METHOD, TK_OBJ_SHORTHAND, TK_OPT_PROP, TK_TYPE_ASSERT } from "../../hir/schema.ts";
import { readCallArgAt, readCallArgCount, readSliceAt, readSliceLen } from "../../hir/tree/ops.ts";
import type { TreeSeg } from "../../hir/tree/segment.ts";
import { LIT_STRING, TUP_REQ, TY_CLASS, TY_LIT, TY_TUPLE } from "../../hir/types/types.ts";

const JAVA_CLASS: DefKey = makeDefKey(makeModuleKey("std", "src/lith/jni.ts"), "JavaClass"), EXTEND = "extend";

/** Why a definition cannot be read; the message says what to write. */
class Unreadable extends Error {
  readonly at: NodeId;
  constructor(at: NodeId, what: string) {
    super(`Android takes no new classes at run time, so the build makes those of \`extend\`, and has to read their definition: ${what}`);
    this.at = at;
  }
}

class Reader {
  readonly #seg: TreeSeg;
  constructor(seg: TreeSeg) { this.#seg = seg; }

  #ofType(type: LocalTypeId): string | undefined {
    const t = this.#seg.types.getType(type);
    return t?.tag === TY_LIT && t.lit.kind === LIT_STRING ? t.lit.value : undefined;
  }
  /** `as const` and the like change nothing here. */
  #bare(n: NodeId): NodeId {
    while (this.#seg.is(n, TK_TYPE_ASSERT)) n = asNodeId(this.#seg.slotA(n));
    return n;
  }
  text(n: NodeId, what: string): string {
    const at = this.#bare(n), text = this.#seg.is(at, HK_LIT_STR) ? this.#seg.strings.get(asStrId(this.#seg.slotA(at))) : this.#ofType(this.#seg.typeOf(at));
    if (text === undefined) throw new Unreadable(n, `${what} must be a string literal`);
    return text;
  }
  texts(n: NodeId, what: string): string[] {
    const seg = this.#seg, at = this.#bare(n);
    if (seg.is(at, HK_ARRAY_LIT)) return Array.from({ length: readSliceLen(seg, at) }, (_, i) => this.text(readSliceAt(seg, at, i), what));
    const t = seg.types.getType(seg.typeOf(at));
    if (t?.tag === TY_TUPLE) {
      const all = t.elements.map(e => e.kind === TUP_REQ ? this.#ofType(e.type) : undefined).filter(text => text !== undefined);
      if (all.length === t.elements.length) return all;
    }
    throw new Unreadable(n, `${what} must be written as an array of string literals`);
  }
  /** The entries of an object literal, in their order. */
  entries(n: NodeId, what: string): Map<string, NodeId> {
    const seg = this.#seg, at = this.#bare(n), entries = new Map<string, NodeId>();
    if (!seg.is(at, HK_OBJECT_LIT)) throw new Unreadable(n, `${what} must be an object literal, without accessors and \`this\``);
    for (let i = 0; i < readSliceLen(seg, at); i++) {
      const e = readSliceAt(seg, at, i);
      if (!seg.is(e, HK_OBJ_PROP) && !seg.is(e, TK_OBJ_SHORTHAND) && !seg.is(e, TK_OBJ_METHOD)) throw new Unreadable(e, `${what} must name each property`);
      entries.set(seg.strings.get(asStrId(seg.slotB(e))), asNodeId(seg.slotA(e)));
    }
    return entries;
  }

  /** The Java class name of `JavaClass<"...">` if `n` has that type, else undefined. */
  javaClass(n: NodeId): string | undefined {
    const t = this.#seg.types.getType(this.#seg.typeOf(n));
    return t?.tag === TY_CLASS && t.def === JAVA_CLASS ? this.#ofType(t.typeArgs[0]!) : undefined;
  }
  /** The Java class that `n`, which is read, is `extend` of: "" when its type does not say; undefined when it is something else. */
  parent(n: NodeId): string | undefined {
    const seg = this.#seg;
    if (!seg.is(n, HK_PROP) && !seg.is(n, TK_OPT_PROP) || seg.strings.get(asStrId(seg.slotB(n))) !== EXTEND) return undefined;
    const t = seg.types.getType(seg.typeOf(asNodeId(seg.slotA(n))));
    return t?.tag === TY_CLASS && t.def === JAVA_CLASS ? this.#ofType(t.typeArgs[0]!) ?? "" : undefined;
  }
  extension(call: NodeId, parent: string): Extension {
    const seg = this.#seg;
    if (parent === "") throw new Unreadable(call, "the name given to `find` must be a string literal");
    if (readCallArgCount(seg, call) !== 1) throw new Unreadable(call, "it is the one argument");
    const argument = readCallArgAt(seg, call, 0), definition = this.entries(argument, "the definition");
    const part = (of: Map<string, NodeId>, name: string, at: NodeId): NodeId => {
      const n = of.get(name);
      if (n === undefined) throw new Unreadable(at, `\`${name}\` is missing`);
      return n;
    };
    const methods = part(definition, "methods", argument);
    return {
      parent,
      create: descriptorOf(this.texts(part(definition, "arguments", argument), "`arguments`").map(valueType), "V"),
      methods: [...this.entries(methods, "`methods`")].map(([key, n]) => {
        const m = this.entries(n, `\`${key}\``), name = m.get("name");
        return {
          name: name === undefined ? key : this.text(name, "`name`"),
          descriptor: descriptorOf(this.texts(part(m, "arguments", n), "`arguments`").map(valueType), typeOf(this.text(part(m, "return", n), "`return`")).descriptor),
        };
      }),
    };
  }
}

/** The class files by the name of the class, with dots, the internal names of `jni.find` classes, and what stands in the way of others. */
export function extendedClasses(fe: FrontendSuccessOutput): { readonly classes: Map<string, Uint8Array>; readonly referenced: readonly string[]; readonly errors: readonly FrontendDiag[] } {
  const classes = new Map<string, Uint8Array>(), referenced = new Set<string>(), errors: FrontendDiag[] = [];
  for (const [key, seg] of fe.tirModules) {
    if (isLibraryModule(key) || fe.executedModules?.has(key) === false) continue;
    const reader = new Reader(seg), called = new Set<NodeId>(), others: NodeId[] = [];
    const attempt = (at: NodeId, read: () => void): void => {
      try {
        read();
      } catch (e) {
        if (!(e instanceof Unreadable) && !(e instanceof TypeError)) throw e;
        const source = fe.sourceBytes?.get(key), pos = Math.max(0, seg.posOf(e instanceof Unreadable ? e.at : at));
        errors.push(resolveRawDiag({ code: "TSS1099", message: e.message, file: fe.moduleFiles?.get(key)?.file ?? key, utf8Pos: pos, utf8End: pos },
          source && computeLineStartsUtf8(source), source));
      }
    };
    for (let i = 1; i < seg.nodeCount; i++) {
      const n = asNodeId(i);
      if (reader.parent(n) !== undefined) others.push(n);
      if (!seg.is(n, TK_CALL)) continue;
      const found = reader.javaClass(n);
      if (found !== undefined) referenced.add(found.replaceAll(".", "/"));
      const callee = asNodeId(seg.slotA(n)), parent = reader.parent(callee);
      if (parent === undefined) continue;
      called.add(callee);
      attempt(n, () => {
        const e = reader.extension(n, parent);
        classes.set(extensionName(e), extensionClass(e));
      });
    }
    for (const n of others) if (!called.has(n)) attempt(n, () => { throw new Unreadable(n, "call it directly"); });
  }
  return { classes, referenced: [...referenced].sort(), errors };
}
