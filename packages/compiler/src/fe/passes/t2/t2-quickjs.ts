// The typed boundary of lith:quickjs: after user macros and before t5 (like t2-serde and t2-ffi).
//
//   js.evaluate<T>(code, options?)  ->  __qjsEvaluate<T>(js, code, options, "<T>", table => [codec, …])
//   js.set(name, value)             ->  __qjsSet(js, name, value, "<T>", table => [codec, …])
//
// There is one codec for each type that T reaches, T first. They refer to each other by their index in `table`, so types can
// be recursive. The code of a codec reads and writes the declared fields, and calls with the declared parameters; the rest is in
// packages/std/src/lith/quickjs-engine.ts.
//
// LITH-QJS-001: a type that has no codec. The message names the place in T.
import { asNodeId, asStrId, makeDefKey, makeModuleKey, type DefKey, type LocalTypeId as Ty, type NodeId as Node } from "../../../hir/ids.ts";
import { createTirFinalizeCtx, type ExternalTypeResolver } from "../../../hir/macro/macro-api.ts";
import { ASSERT_AS, HK_PROP, TK_CALL, TK_SPREAD } from "../../../hir/schema.ts";
import { forEachChild, readCallArgAt, readCallArgCount, readCallTypeArgAt, readCallTypeArgCount } from "../../../hir/tree/ops.ts";
import type { WorkSeg } from "../../../hir/tree/segment.ts";
import {
  LIT_BIGINT, MEM_OPTIONAL, TY_ARRAY, TY_BOOLEAN, TY_CLASS, TY_FUNC, TY_IFACE, TY_LIT, TY_NULL, TY_NUMBER,
  TY_OBJECT, TY_STRING, TY_UNDEFINED, TY_UNION, TY_UNKNOWN, TY_VOID,
} from "../../../hir/types/type-tags.ts";
import { TypeTable, type FuncSig } from "../../../hir/types/types.ts";
import type { LocalProgramTypeContext } from "../../assemble/type-import.ts";
import type { RawDiag } from "../../base.ts";

export const LITH_QJS_001 = "LITH-QJS-001";
export const QUICKJS_MODULE = makeModuleKey("lith", "quickjs");
const ENGINE = makeDefKey(QUICKJS_MODULE, "QuickJS");
const ENGINE_MODULE = makeModuleKey("std", "src/lith/quickjs-engine.ts");
/** Classes of the standard library that cross as what they are. */
const PROMISE = makeDefKey(makeModuleKey("std", "src/async/promise.ts"), "Promise");
const BUILTINS: ReadonlyMap<DefKey, string> = new Map([
  [makeDefKey(makeModuleKey("std", "src/binary/buffer.ts"), "Uint8Array"), "Uint8Array"],
  [makeDefKey(makeModuleKey("std", "src/values/errors.ts"), "Error"), "Error"],
]);

// The kinds of values of the native module (crates/lith-quickjs/native/quickjs_module.c)
const KIND = { undefined: 0, null: 1, boolean: 2, number: 3, string: 4, array: 6, function: 7, object: 8, promise: 9, Uint8Array: 10 } as const;
type Kind = keyof typeof KIND;

interface Field { readonly name: string; readonly row: number; readonly type: Ty }
type Row =
  | { readonly tag: "primitive"; readonly name: string }
  | { readonly tag: "literal"; readonly values: readonly (string | number | boolean)[] }
  | { readonly tag: "array" | "record" | "promise"; readonly of: number }
  | { readonly tag: "union"; readonly kinds: readonly number[]; readonly rows: readonly number[] }
  | { readonly tag: "object"; readonly type: Ty; readonly required: readonly Field[]; readonly optional: readonly Field[] }
  | { readonly tag: "function"; readonly type: Ty; readonly key: string; readonly params: readonly Field[]; readonly result: Field };

class NoCodec extends Error {}

export function expandQuickJS(w: WorkSeg, ctx: LocalProgramTypeContext, resolver: ExternalTypeResolver, diags: RawDiag[], file: string,
  canonical: (key: DefKey) => DefKey): number {
  const t = w.types;
  const raw = (id: Ty) => t.getType(TypeTable.unwrapLocalType(t, id));
  const isEngine = (id: Ty): boolean => {
    const type = raw(id);
    return type?.tag === TY_CLASS && canonical(type.def) === ENGINE;
  };

  // ---- the sites ----
  const sites: { site: Node; method: "evaluate" | "set" }[] = [];
  const seen = new Set<Node>();
  function visitSite(site: Node): void {
    if (!site || seen.has(site)) return;
    seen.add(site);
    forEachChild(w, site, visitSite);
    if (!w.is(site, TK_CALL)) return;
    const callee = asNodeId(w.slotA(site));
    if (!w.is(callee, HK_PROP)) return;
    const method = w.strings.get(asStrId(w.slotB(callee)));
    if ((method === "evaluate" || method === "set") && isEngine(w.typeOf(asNodeId(w.slotA(callee))))) sites.push({ site, method });
  }
  for (let i = 0; i < w.rootCount(); i++) visitSite(w.rootAt(i));
  if (sites.length === 0) return 0;

  const e = createTirFinalizeCtx({ work: w, collections: [], typeTable: t, resolver }).editor;
  const num = t.internNumber(), str = t.internString(), bool = t.internBoolean(), unk = t.internUnknown();
  const undef = t.internUndefined(), voidT = t.internVoid();
  const nums = t.internArray(num, false), strs = t.internArray(str, false);
  const n = (x: number) => e.litNum(num, x);
  const s = (x: string) => e.litStr(str, x);
  const helper = (name: string, args: Node[], result?: Ty, typeArgs: Ty[] = []) => e.callDef(makeDefKey(ENGINE_MODULE, name), args, typeArgs, result);
  /** The type of a parameter of a helper: the closures below have exactly the types that it declares. */
  const parameter = (name: string, index: number, module = ENGINE_MODULE): Ty => {
    const fn = raw(w.getBind(e.importValue(makeDefKey(module, name))).typeId);
    if (fn?.tag !== TY_FUNC) throw new Error(`t2-quickjs: ${name} is not a function`);
    return fn.signatures[0]!.params[index]!.type;
  };

  // ---- planning ----
  function plan(root: Ty): Row[] {
    const rows: (Row | undefined)[] = [];
    const ids = new Map<Ty, number>();
    const refuse = (where: string, why: string): never => {
      throw new NoCodec(`${where} cannot cross between the program and JavaScript: ${why}`);
    };
    const add = (id: Ty | undefined, make: () => Row): number => {
      const index = rows.length;
      if (id !== undefined) ids.set(id, index);
      rows.push(undefined);
      rows[index] = make();
      return index;
    };
    const signature = (id: Ty, sig: FuncSig, where: string): Row => {
      if (sig.typeParams.length > 0) refuse(where, "it is a generic function");
      if (sig.params.some(p => p.rest)) refuse(where, "it is a function with a rest parameter");
      const params = sig.params.map((p, i): Field => {
        const type = p.optional ? t.internUnion([p.type, undef]) : p.type;
        return { name: "a" + i, type, row: visit(type, `${where}, parameter '${p.name}'`) };
      });
      const result: Field = { name: "", type: sig.returnType, row: visit(sig.returnType, `${where}, result`) };
      return { tag: "function", type: id, key: t.canonKeyOf(id), params, result };
    };
    const visit = (type: Ty, where: string): number => {
      const id = TypeTable.unwrapLocalType(t, type);
      const known = ids.get(id);
      if (known !== undefined) return known;
      let x = raw(id);
      if (x?.tag === TY_CLASS) {
        const key = canonical(x.def), builtin = BUILTINS.get(key), of = x.typeArgs[0];
        if (builtin !== undefined) return add(id, () => ({ tag: "primitive", name: builtin }));
        if (key === PROMISE && of !== undefined) return add(id, () => ({ tag: "promise", of: visit(of, where + ", awaited") }));
        return refuse(where, "it is an instance of a class. Pass an object with the data, or functions that use the instance");
      }
      if (x?.tag === TY_IFACE) {
        const body = ctx.expandIface(x.def, x.typeArgs);
        x = body === undefined ? undefined : raw(body);
      }
      switch (x?.tag) {
        case TY_NUMBER: return add(id, () => ({ tag: "primitive", name: "number" }));
        case TY_STRING: return add(id, () => ({ tag: "primitive", name: "string" }));
        case TY_BOOLEAN: return add(id, () => ({ tag: "primitive", name: "boolean" }));
        case TY_UNDEFINED: return add(id, () => ({ tag: "primitive", name: "undefined" }));
        case TY_VOID: return add(id, () => ({ tag: "primitive", name: "void" }));
        case TY_NULL: return add(id, () => ({ tag: "primitive", name: "null" }));
        case TY_UNKNOWN: return add(id, () => ({ tag: "primitive", name: "unknown" }));
        case TY_LIT: {
          const { lit } = x;
          if (lit.kind === LIT_BIGINT) return refuse(where, "bigint is not supported");
          return add(id, () => ({ tag: "literal", values: [lit.value as string | number | boolean] }));
        }
        case TY_ARRAY: {
          const { elem } = x;
          return add(id, () => ({ tag: "array", of: visit(elem, where + "[]") }));
        }
        case TY_FUNC: {
          const sigs = x.signatures;
          if (sigs.length !== 1) return refuse(where, "it is an overloaded function");
          return add(id, () => signature(id, sigs[0]!, where));
        }
        case TY_UNION: {
          const { members } = x;
          return add(id, () => union(members, where));
        }
        case TY_OBJECT: {
          const { members, callSignatures, constructSignatures, stringIndex, numberIndex } = x;
          if (constructSignatures.length > 0) return refuse(where, "it is a constructor");
          if (callSignatures.length > 0) {
            if (members.length > 0) return refuse(where, "it is a function with properties");
            if (callSignatures.length > 1) return refuse(where, "it is an overloaded function");
            return add(id, () => signature(id, callSignatures[0]!, where));
          }
          if (stringIndex !== undefined) {
            if (members.length > 0) return refuse(where, "it has declared fields and an index signature");
            return add(id, () => ({ tag: "record", of: visit(stringIndex.valueType, where + "[key]") }));
          }
          if (numberIndex !== undefined || members.some(m => m.sym !== 0)) return refuse(where, "it has a numeric index signature or a symbol as a key");
          if (members.length === 0) return refuse(where, "`{}` says nothing about the value. Use `unknown`");
          return add(id, () => {
            const required: Field[] = [], optional: Field[] = [];
            for (const m of members) (m.flags & MEM_OPTIONAL ? optional : required).push({ name: m.name, type: m.type, row: visit(m.type, `${where}.${m.name}`) });
            return { tag: "object", type: id, required, optional };
          });
        }
        default: return refuse(where, `the type ${t.canonKeyOf(id)} is not supported`);
      }
    };
    // Which value has which type is decided by its kind, so a kind belongs to one member. All literals are one member.
    const union = (members: readonly Ty[], where: string): Row => {
      const values: (string | number | boolean)[] = [], arms: { kinds: Kind[]; row: number }[] = [];
      for (const member of members) {
        const x = raw(member);
        if (x?.tag === TY_LIT && x.lit.kind !== LIT_BIGINT) {
          values.push(x.lit.value as string | number | boolean);
          continue;
        }
        const row = visit(member, where);
        arms.push({ kinds: [kindOf(rows[row], member)], row });
      }
      if (values.length > 0) {
        const kinds = [...new Set(values.map(v => typeof v as "string" | "number" | "boolean"))];
        arms.push({ kinds, row: add(undefined, () => ({ tag: "literal", values })) });
      }
      const kinds: number[] = [], to: number[] = [];
      for (const arm of arms) for (const kind of arm.kinds) {
        if (kinds.includes(KIND[kind])) return refuse(where, `the union has two types whose values are both '${kind}'`);
        kinds.push(KIND[kind]);
        to.push(arm.row);
      }
      return { tag: "union", kinds, rows: to };
    };
    const kindOf = (row: Row | undefined, type: Ty): Kind => {
      if (row === undefined) return raw(type)?.tag === TY_FUNC ? "function" : "object"; // a type inside itself
      switch (row.tag) {
        case "primitive": return row.name === "void" ? "undefined" : row.name === "Error" ? "object" : row.name as Kind;
        case "record": return "object";
        case "array": case "promise": case "object": case "function": return row.tag;
        default: throw new Error("t2-quickjs: a union in a union");
      }
    };
    visit(root, "The value");
    return rows as Row[];
  }

  // ---- code ----
  /** The last two arguments of `__qjsEvaluate` and `__qjsSet`. */
  function codecs(root: Ty): [Node, Node] {
    const rows = plan(root);
    return [s(t.canonKeyOf(root)), e.closure(parameter("__qjsSet", 4, QUICKJS_MODULE), ["table"], read => {
      const g = () => read(0);
      const primitive = (row: number): string | undefined => {
        const x = rows[row]!;
        return x.tag === "primitive" ? x.name : undefined;
      };
      const push = (engine: () => Node, f: Field, value: Node): Node => {
        switch (primitive(f.row)) {
          case "number": return helper("__qjsPushNumber", [engine(), value]);
          case "string": return helper("__qjsPushString", [engine(), value]);
          case "boolean": return helper("__qjsPushBoolean", [engine(), value]);
          default: return helper("__qjsPush", [engine(), g(), n(f.row), value]);
        }
      };
      const take = (engine: () => Node, f: Field, self?: () => Node): Node => {
        switch (primitive(f.row)) {
          case "number": return helper("__qjsTakeNumber", [engine()]);
          case "string": return helper("__qjsTakeString", [engine()]);
          case "boolean": return helper("__qjsTakeBoolean", [engine()]);
          case "void": return helper("__qjsTakeVoid", [engine()]);
          default: {
            const value = self !== undefined ? helper("__qjsTakeMethod", [engine(), g(), n(f.row), self()]) : helper("__qjsTake", [engine(), g(), n(f.row)]);
            return typed(f.type, value);
          }
        }
      };
      const typed = (type: Ty, value: Node): Node => raw(type)?.tag === TY_UNKNOWN ? value : e.typeAssert(type, ASSERT_AS, value);
      const sequence = (type: Ty, steps: Node[], last: Node): Node => steps.reduceRight((rest, step) => e.seq(type, step, rest), last);
      const callable = (row: number): boolean => {
        const x = rows[row]!;
        return x.tag === "function" || x.tag === "union" && x.rows.some(callable);
      };

      const codec = (row: Row): Node => {
        switch (row.tag) {
          case "primitive": return helper("__qjsPrimitive", [s(row.name)]);
          case "literal": return helper("__qjsLiteral", [e.arrayLit(t.internArray(unk, false),
            row.values.map(v => typeof v === "string" ? s(v) : typeof v === "number" ? n(v) : e.litBool(bool, v)))]);
          case "array": return helper("__qjsArray", [g(), n(row.of)]);
          case "record": return helper("__qjsRecord", [g(), n(row.of)]);
          case "promise": return helper("__qjsPromise", [g(), n(row.of)]);
          case "union": return helper("__qjsUnion", [g(), e.arrayLit(nums, row.kinds.map(n)), e.arrayLit(nums, row.rows.map(n))]);
          case "object": {
            const { type, required, optional } = row;
            const pushed = e.closure(parameter("__qjsObject", 4), ["e", "value"], p => sequence(voidT, required.flatMap(f => [
              push(() => p(0), f, e.prop(f.type, e.typeAssert(type, ASSERT_AS, p(1)), w.internStr(f.name))),
              helper("__qjsSetField", [p(0), s(f.name)]),
            ]), helper("__qjsOpen", [p(0)])));
            const taken = e.closure(parameter("__qjsObject", 5), ["e", "self"], p => e.object(type, required.map(f => ({
              name: f.name,
              value: e.seq(f.type, helper("__qjsGetField", [p(0), s(f.name)]), take(() => p(0), f, callable(f.row) ? () => p(1) : undefined)),
            }))));
            return helper("__qjsObject", [g(), e.litBool(bool, [...required, ...optional].some(f => callable(f.row))),
              e.arrayLit(strs, optional.map(f => s(f.name))), e.arrayLit(nums, optional.map(f => n(f.row))), pushed, taken]);
          }
          case "function": {
            const { type, key, params, result } = row;
            const nothing = primitive(result.row) === "void";
            const run = e.closure(parameter("__qjsFunction", 1), ["e", "target"], p => {
              const args = params.map(f => e.seq(f.type, helper("__qjsArgument", [p(0), n(Number(f.name.slice(1)))]), take(() => p(0), f)));
              const called = e.call(result.type, e.typeAssert(type, ASSERT_AS, p(1)), args);
              return nothing ? called : push(() => p(0), result, called);
            });
            const fnType = t.internFunc([{ params: params.map(f => ({ name: f.name, type: f.type })), returnType: result.type }]);
            const made = e.closure(parameter("__qjsFunction", 2), ["e", "reference", "self"], o => e.typeAssert(type, ASSERT_AS,
              e.closure(fnType, params.map(f => f.name), a => {
                const pushes = params.map((f, i) => push(() => o(0), f, a(i)));
                // Numbers, strings and booleans always reach the stack. Others can fail, and what is there goes again.
                const plain = params.every(f => ["number", "string", "boolean"].includes(primitive(f.row) ?? ""));
                const steps = [helper("__qjsOpen", [o(0)]), ...plain || pushes.length === 0 ? pushes
                  : [helper("__qjsArguments", [o(0), e.closure(parameter("__qjsArguments", 1), [], () => sequence(voidT, pushes.slice(0, -1), pushes[pushes.length - 1]!))])],
                  helper("__qjsCall", [o(0), o(1), o(2), n(params.length)])];
                const scalar = ["number", "string", "boolean", "void"].includes(primitive(result.row) ?? "");
                const value = scalar ? take(() => o(0), result) : typed(result.type, helper("__qjsResult", [o(0), g(), n(result.row)]));
                if (nothing) return sequence(voidT, [...steps, value], helper("__qjsDone", [o(0), e.litUndef(undef)], voidT, [voidT]));
                return sequence(result.type, steps, scalar ? helper("__qjsDone", [o(0), value], result.type, [result.type]) : value);
              })));
            return helper("__qjsFunction", [s(key), run, made]);
          }
        }
      };
      return e.arrayLit(parameter("__qjsPush", 1), rows.map(codec));
    })];
  }

  // ---- the rewrite ----
  let count = 0;
  for (const { site, method } of sites) {
    try {
      const argc = readCallArgCount(w, site), receiver = asNodeId(w.slotA(asNodeId(w.slotA(site))));
      for (let i = 0; i < argc; i++) if (w.is(readCallArgAt(w, site, i), TK_SPREAD)) throw new NoCodec(`${method} cannot be called with \`...\` arguments`);
      const type = readCallTypeArgCount(w, site) > 0 ? readCallTypeArgAt(w, site, 0) : method === "set" ? w.typeOf(readCallArgAt(w, site, 1)) : unk;
      const typed = codecs(type), siteType = w.typeOf(site);
      const js = e.moveNode(receiver), first = e.moveNode(readCallArgAt(w, site, 0));
      const second = argc > 1 ? e.moveNode(readCallArgAt(w, site, 1)) : e.litUndef(undef);
      e.withOrigin(site, () => e.replaceNode(site, method === "set"
        ? e.callDef(makeDefKey(QUICKJS_MODULE, "__qjsSet"), [js, first, second, ...typed])
        : e.callDef(makeDefKey(QUICKJS_MODULE, "__qjsEvaluate"), [js, first, second, ...typed], [siteType], siteType)));
      count++;
    } catch (error) {
      if (!(error instanceof NoCodec)) throw error;
      const pos = Math.max(0, w.posOf(site));
      diags.push({ code: LITH_QJS_001, message: `${LITH_QJS_001}: ${error.message}`, file, utf8Pos: pos, utf8End: pos });
    }
  }
  return count;
}
