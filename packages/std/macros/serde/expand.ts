// Typed readers and writers of lith:serde and JSON: one function per type, format and options, shared by the calls of a module.
import {
  AOP_ASSIGN, ASSERT_AS, LIT_NUMBER, TY_LIT, BIND_LET, BOP_ADD, BOP_BIT_AND, BOP_BIT_OR, BOP_EQ, BOP_LT, BOP_NE, LOP_AND, NO_NODE, TK_ARROW_FN, TK_FN_EXPR, TY_BIGINT, TY_BOOLEAN, TY_NULL,
  TY_NUMBER, TY_STRING, TY_UNDEFINED, TY_UNKNOWN, TY_VOID, UOP_BIT_NOT, VAR_LET, makeDefKey, makeModuleKey,
  type DefKey, type ExprId as Node, type GeneratedFunction, type LocalTypeId as Ty, type StmtId, type TirMacroContext,
} from "@typelith/compiler/macro-sdk";
import { codecMethods } from "./demand.ts";
import { optionsOf, Unsupported } from "./options.ts";
import { checkPlan, createSerdePlanner, type Literal, type SerdePlanner, type Width } from "./plan.ts";

const API = makeModuleKey("std", "src/lith/serde-api.ts"), CURSOR = makeModuleKey("std", "src/lith/serde-cursor.ts"), JSON_MODULE = makeModuleKey("std", "src/lith/serde-json.ts");
/** The formats of lith:serde that are known when compiling, by their constants. */
export const FORMATS: ReadonlyMap<DefKey, DefKey> = new Map(["json", "json5", "toml", "cbor", "yaml", "dotenv"].map(name =>
  [makeDefKey(API, name), makeDefKey(API, name.charAt(0).toUpperCase() + name.slice(1))] as const));
type Call = (...args: Node[]) => Node;
export type Options = ReturnType<typeof optionsOf>;
const FUNCTIONS = {}, REFUSED = {};

export interface Expander {
  readonly plan: SerdePlanner;
  /** No options. */
  readonly empty: Options;
  /** `format`: NO_NODE for JSON as ECMAScript has it. */
  specialize(id: Ty, format: Node, options: Options, op: string, argument: Node, result: Ty, demand: number): Node;
  optionsAt(node: Node): Options;
}

export function createExpander(ctx: TirMacroContext): Expander {
  const { reader: tir, types: t, editor: e } = ctx;
  const generated = ctx.shared(FUNCTIONS, () => new Map<string, GeneratedFunction>());
  /** What had no code: every call that needs it is an error of its own. */
  const refused = ctx.shared(REFUSED, () => new Map<string, unknown>());
  const num = e.internPrimitiveType(TY_NUMBER), str = e.internPrimitiveType(TY_STRING), bool = e.internPrimitiveType(TY_BOOLEAN), any = e.internPrimitiveType(TY_UNKNOWN);
  const undef = e.internPrimitiveType(TY_UNDEFINED);
  const n = (x: number) => e.litNum(num, x);
  const s = (x: string) => e.litStr(str, x);
  const eq = (x: Node, y: Node) => e.binary(bool, BOP_EQ, x, y);
  const add = (x: Node, y: Node) => e.binary(num, BOP_ADD, x, y);
  const lt = (x: Node, y: Node) => e.binary(bool, BOP_LT, x, y);
  const set = (ty: Ty, x: Node, v: Node) => e.exprStmt(e.assign(ty, AOP_ASSIGN, x, v));
  const rt = (name: string, ...args: Node[]) => e.callDef(makeDefKey(JSON_MODULE, "__json" + name), args);
  const helper = (name: string, ...args: Node[]) => e.callDef(makeDefKey(API, "__" + name), args);
  const fit = (name: string, ...args: Node[]) => e.callDef(makeDefKey(CURSOR, name), args);
  const failSerde = (what: string, offset: Node) =>
    e.callDef(makeDefKey(CURSOR, "failSerde"), [s("$"), s(what), offset]);
  const plan = createSerdePlanner(t, any, "deferred");
  const { member, callable, readPlan, writePlan } = plan;
  function invoke(obj: Node, method: string, ...args: Node[]) {
    const ty = member(tir.typeOf(obj), method);
    const fn = ty && callable(ty);
    if (!ty || !fn) throw new Unsupported("missing method " + method + " on " + t.keyOf(tir.typeOf(obj)));
    return e.call(fn.signatures[0]!.returnType, e.prop(ty, obj, e.internStr(method)), args);
  }
  /** A read or a write of a scalar. The type of a method with overloads is that of its implementation, and a call names the signature it means. */
  function scalarCall(obj: Node, method: string, args: Node[], result: Ty) {
    const type = e.internFuncType([{ params: args.map((a, i) => ({ name: "a" + i, type: tir.typeOf(a) })), returnType: result }]);
    return e.call(result, e.prop(type, obj, e.internStr(method)), args);
  }
  /** The arguments that say how wide a number is. */
  const bits = (x: number) => e.litNum(e.internType({ tag: TY_LIT, lit: { kind: LIT_NUMBER, value: x } }), x);
  const widthOf = (w: Width) => w.bits === undefined ? [] : w.kind === "float" ? [bits(w.bits)] : [bits(w.bits), e.litBool(bool, w.kind === "signed")];
  const literal = (v: Literal) =>
    typeof v === "string" ? s(v) : typeof v === "number" ? n(v) : e.litBool(bool, v);
  // Short-circuit on the first match. Keep the tree shallow for large literal unions.
  function matchesNone(value: () => Node, lits: readonly Literal[], lo = 0, hi = lits.length): Node {
    if (hi === lo) return e.litBool(bool, true);
    if (hi === lo + 1) return e.binary(bool, BOP_NE, value(), literal(lits[lo]!));
    const mid = (lo + hi) >>> 1;
    return e.logical(bool, LOP_AND, matchesNone(value, lits, lo, mid), matchesNone(value, lits, mid, hi));
  }
  // The names end in what they are specialized for: `$` and a number tell two of one name apart.
  const named = (prefix: string, source: string): string => prefix + source;
  // A module constant shared by the generated functions: each use reads it.
  function shared(name: string, init: () => Node): Node {
    const bind = e.prologueConst(name, name.slice(0, name.indexOf("\$") + 1) + "c", init);
    return e.ident(tir.getBind(bind).typeId, bind, e.internStr(tir.getBind(bind).name));
  }
  const table = (names: string[]) => shared(named("__fields$", names.map(k => k.length + ":" + k).join("")), () => {
    // Build the immutable probe layout once at expansion. Zero denotes
    // empty, so the first field is encoded as 1. Match the Tape hash on
    // UTF-8, including TextEncoder's replacement of unpaired surrogates.
    let capacity = 2;
    while (capacity < names.length * 2) capacity *= 2;
    const slots = new Int32Array(capacity);
    const encoder = new TextEncoder();
    for (let i = 0; i < names.length; i++) {
      const bytes = encoder.encode(names[i]!);
      let hash = 5381;
      for (let j = 0; j < bytes.length; j++) hash = (hash * 33 + bytes[j]!) | 0;
      let at = hash & (capacity - 1);
      while (slots[at]) at = (at + 1) & (capacity - 1);
      slots[at] = i + 1;
    }
    const entries: Node[] = [];
    for (let i = 0; i < slots.length; i++) entries.push(n(slots[i]!));
    return rt("Fields", e.arrayLit(e.internArrayType(str), names.map(s)), e.arrayLit(e.internArrayType(num), entries));
  });
  // One written converter serves every arm of a union. A function literal is evaluated once, any other expression where it is
  // used, as if written there.
  function converter(opts: typeof empty, m: { name: string; type: Ty }, method: "fromWire" | "toWire") {
    const field = m.name;
    const fn = opts.codecs.get(field)!.get(method)!;
    const { wire, result } = plan.converterTypes(tir.typeOf(fn), method, m.type);
    const literal = tir.is(fn, TK_ARROW_FN) || tir.is(fn, TK_FN_EXPR);
    const read = () => literal ? shared(named("__with$", opts.key + field.length + ":" + field + method), () => fn) : e.copyNode(fn) as Node;
    return { wire, call: (arg: Node) => e.call(result, read(), [arg]) };
  }
  function generate(name: string, params: { name: string; type: Ty }[], result: Ty, build: (body: Node[], args: (() => Node)[]) => void): Call {
    const problem = refused.get(name);
    if (problem !== undefined) throw problem;
    let fn = generated.get(name);
    if (fn === undefined) {
      fn = e.declareFunction(name.slice(0, name.indexOf("$") + 1) + "f", params, result);
      generated.set(name, fn);
      try {
        fn.define(param => {
          const body: Node[] = [];
          build(body, params.map((_, i) => () => param(i)));
          return body;
        });
      } catch (error) {
        refused.set(name, error);
        throw error;
      }
    }
    const made = fn;
    return (...args) => made.call(args);
  }
  function local(body: Node[], label: string, ty: Ty, init: Node) {
    const b = e.addLocalBind(label, ty, BIND_LET);
    const get = () => e.ident(ty, b, e.internStr(label));
    body.push(e.varStmt(VAR_LET, get(), init));
    return get;
  }
  const ret = (x: Node) => e.returnStmt(x);
  const empty = optionsOf(tir, t);
  function specialize(id: Ty, format: Node, options: typeof empty, op: string, argument: Node, result: Ty, demand: number) {
    const global = format === NO_NODE;
    const formatDef = global ? undefined : tir.resolveTargetDef(format);
    const ft = global ? str : tir.typeOf(format);
    const staticFormat = formatDef === undefined ? undefined : FORMATS.get(t.canonicalDef(formatDef));
    const formatKey = global ? makeDefKey(JSON_MODULE, "JsonTapeReader") : staticFormat ?? t.keyOf(ft);
    const source = (ty: Ty, opts: typeof empty) => t.keyOf(ty) + "|" + formatKey + "|" + opts.key;
    const helperName = (prefix: string, ty: Ty, opts: typeof empty) => named(prefix, source(ty, opts));
    if (!global && !staticFormat) plan.requireFormat(ft, formatKey);
    // Statements rejecting a key outside the literal set; `offset` is the failure position node.
    function checkMapKey(into: Node[], key: () => Node, lits: string[], offset: Node) {
      into.push(e.ifStmt(matchesNone(key, lits), e.exprStmt(helper("keyError",
        key(), s("map key " + lits.map(l => '"' + l + '"').join(" | ")), offset))));
    }
    function staticCall(cls: DefKey, method: string, args: Node[]) {
      const ty = t.staticMethod(cls, method);
      if (ty === undefined) throw new Unsupported("no static " + method + " on " + cls);
      const fn = callable(ty);
      if (!fn) throw new Unsupported("expected format factory");
      const bind = e.importValue(cls);
      const receiver = e.ident(tir.getBind(bind).typeId, bind, e.internStr(tir.getBind(bind).name));
      return e.call(fn.signatures[0]!.returnType, e.prop(ty, receiver, e.internStr(method)), args);
    }
    const factory = (receiver: Node, method: string, ...args: Node[]) => staticFormat
      ? staticCall(staticFormat, method, args) : invoke(receiver, method, ...args);
    function reader(ty: Ty, cursor: Ty, opts: typeof empty): Call {
      return generate(helperName("__readJson$", ty, opts), [{ name: "cursor", type: cursor }], ty, (body, args) => {
        const c = args[0]!;
        const r = (method: string, ...xs: Node[]) => invoke(c(), method, ...xs);
        const read = (child: Ty) => reader(child, cursor, empty)(c());
        const fail = (what: string) => e.exprStmt(global ? r("fail", s(what)) : failSerde(what, r("saveMark")));
        function guarded(stmt: Node, onError: (error: Node) => Node) {
          return e.tryStmt(e.block([stmt]), e.catchError("cause", error => [onError(error())]));
        }
        const p = readPlan(ty, opts, global);
        // Root options reach every arm of a union. Containers below still use none.
        const readArm = (child: Ty) => reader(child, cursor, opts)(c());
        switch (p.tag) {
        case "bytes": body.push(ret(r("readBytes"))); return;
        case "url": body.push(ret(helper("url", r("readString")))); return;
        case "temporal": body.push(ret(staticCall(p.def!, "from", [r("readString")]))); return;
        case "set": body.push(ret(e.typeAssert(ty, ASSERT_AS, helper("set", read(e.internArrayType(p.element)))))); return;
        case "map": {
          const state = local(body, "mapState", num, r("openMap"));
          const map = local(body, "map", ty, e.typeAssert(ty, ASSERT_AS, helper("map")));
          const lits = p.keys;
          const step: Node[] = [];
          const key = local(step, "mapKey", str, r("key"));
          if (lits) checkMapKey(step, key, lits, r("saveMark"));
          step.push(e.exprStmt(invoke(map(), "set", lits ? e.typeAssert(p.key, ASSERT_AS, key()) : key(), read(p.value))));
          body.push(e.whileStmt(e.binary(bool, BOP_NE, r("mapNextField", state(), table([])), n(-2)), e.block(step)), ret(map()));
          return;
        }
        case "any":
          body.push(ret(member(cursor, "readAny") ? r("readAny") : helper("any", c())));
          return;
        case "nullable":
          if (p.null) body.push(e.ifStmt(eq(r("tag"), n(1)), e.block([ret(r("readNull"))])));
          body.push(ret(readArm(p.inner)));
          return;
        case "union": {
          const tag = local(body, "tag", num, r("tag"));
          // Binary formats (CBOR) report integers as TAG_INT (4), and a union
          // never carries a bigint arm here, so every integer is a number.
          if (p.numbers) body.push(e.ifStmt(eq(tag(), n(4)), set(num, tag(), n(3))));
          for (const group of p.groups) {
            const { arms, code } = group;
            const branch: Node[] = [];
            if (arms.length === 1) branch.push(ret(readArm(arms[0]!)));
            else {
              const disc = plan.readDiscriminant(group, opts, global);
              const mark = local(branch, "mark", num, r("saveMark"));
              if (disc) {
                const field = (name: string) => { checkPlan(disc.error); return s(name); };
                const value = local(branch, "tagValue", any, disc.wire !== undefined ? rt("Field", c(), field(disc.wire))
                  : member(cursor, "readAny") ? r("readAny") : helper("scalar", c()));
                branch.push(e.exprStmt(r("restoreMark", mark())));
                arms.forEach((m, i) => branch.push(e.ifStmt(eq(value(), literal(disc.values[i]!)), ret(readArm(m)))));
              } else {
                for (const m of arms.slice(0, -1)) {
                  branch.push(e.tryStmt(e.block([ret(readArm(m))]), e.catchError("error", () => [e.exprStmt(r("restoreMark", mark()))])));
                }
                branch.push(ret(readArm(arms[arms.length - 1]!)));
              }
            }
            body.push(e.ifStmt(eq(tag(), n(code)), e.block(branch)));
          }
          body.push(fail(p.expected));
          return;
        }
        case "array": case "tuple": {
          if (p.tag === "array" && p.numeric && member(cursor, "readF64Array")) {
            body.push(ret(r("readF64Array")));
            return;
          }
          const state = local(body, "arrayState", num, r("openArray"));
          const more = () => r("arrayNext", state());
          const element = p.tag === "array" ? p.element : e.internUnionType(p.elements.map(el => el.type));
          const mutable = e.internArrayType(element);
          const array = local(body, "array", mutable, e.arrayLit(mutable, []));
          const push = (el: Ty) => {
            const stmt = e.exprStmt(rt("Push", array(), read(el)));
            return global ? stmt : guarded(stmt, err => e.exprStmt(helper("indexError", err,
              e.prop(num, array(), e.internStr("length")), r("saveMark"))));
          };
          if (p.tag === "array") body.push(e.whileStmt(more(), e.block([push(p.element)])));
          else {
            for (const el of p.elements) {
              checkPlan(el.error);
              body.push(e.ifStmt(more(), push(el.type), el.required ? fail("tuple") : ret(e.typeAssert(ty, ASSERT_AS, array()))));
            }
            body.push(e.ifStmt(more(), fail("tuple")));
          }
          body.push(ret(p.tag === "tuple" ? e.typeAssert(ty, ASSERT_AS, array()) : array()));
          return;
        }
        case "dict": case "object": {
          const state = local(body, "mapState", num, r("openMap"));
          if (p.tag === "object") checkPlan(p.layoutError);
          const names: string[] = p.tag === "dict" ? [] : p.fields.map(m => m.wire);
          const reserved: string[] = p.tag === "dict" ? [] : p.reserved;
          const layout = () => table([...names, ...reserved]);
          const next = () => r("mapNextField", state(), layout());
          const fid = local(body, "fid", num, next());
          const more = () => e.binary(bool, BOP_NE, fid(), n(-2));
          if (p.tag === "dict") {
            const dict = local(body, "dict", ty, e.objectLit(ty, []));
            body.push(e.whileStmt(more(), e.block([e.exprStmt(rt("Set", dict(), r("key"), read(p.value))),
              set(num, fid(), next())])), ret(dict()));
            return;
          }
          // Named members plus an index signature: unmatched keys are the signature's values.
          const { index, unknown } = p;
          const extra = unknown === "preserve" || index !== undefined ? local(body, "extra", any, e.litUndef(undef)) : undefined;
          const masks: { seen: () => Node; required: number }[] = [];
          const fields = p.fields.map((m, index) => {
            if (index % 30 === 0) masks.push({ seen: local(body, "seen", num, n(0)), required: 0 });
            const mask = masks[Math.floor(index / 30)]!;
            const bit = 1 << (index % 30);
            checkPlan(m.error);
            const { skip, required } = m;
            const fallback = m.defaulted ? opts.defaults.get(m.name) : undefined;
            if (required) mask.required |= bit;
            const absent = () => eq(e.binary(num, BOP_BIT_AND, mask.seen(), n(bit)), n(0));
            const tmp = fallback ? m.type : e.internUnionType([m.type, undef]);
            const value = local(body, m.name, tmp, fallback ? e.copyNode(fallback) as Node : e.litUndef(undef));
            return { m, mask, bit, skip, absent, tmp, value };
          });
          const mark = local(body, "valueStart", num, n(0));
          const cases = fields.map(({ m, mask, bit, skip, tmp, value }, index) => {
            if (skip) return e.caseClause(n(index), [e.exprStmt(r("skip")), e.breakStmt()]);
            let decoded: Node;
            if (m.converted) {
              const convert = converter(opts, m, "fromWire");
              decoded = e.typeAssert(m.type, ASSERT_AS, convert.call(read(convert.wire)));
            } else decoded = read(m.type);
            return e.caseClause(n(index), [set(tmp, value(), decoded),
              set(num, mask.seen(), e.binary(num, BOP_BIT_OR, mask.seen(), n(bit))), e.breakStmt()]);
          });
          if (extra) reserved.forEach((key, i) => cases.push(e.caseClause(n(names.length + i), [
            e.exprStmt(helper("keyError", s(key), s("non-conflicting extension key"), r("saveMark"))),
          ])));
          const dynamicValue = () => plan.typedIndex(index) ? read(index!)
            : member(cursor, "readAny") ? r("readAny") : helper("any", c());
          cases.push(e.caseClause(NO_NODE, [extra ? set(any, extra(), rt("Remember", extra(), r("key"), dynamicValue())) : unknown === "deny"
            ? e.exprStmt(helper("keyError", r("key"), s("known field"), r("saveMark"))) : e.exprStmt(r("skip"))]));
          // The field id and value mark dominate the switch. Only a failed read
          // needs its wire spelling, even when the reader has moved into a child.
          const dispatch = guarded(e.switchStmt(fid(), cases), err => {
            if (global) return e.exprStmt(r("retryDuplicate", state(), mark(), layout(), fid(), err));
            let id = fid();
            // skip() and the default arm have always propagated their own errors.
            fields.forEach((f, i) => { if (f.skip) id = e.cond(num, eq(fid(), n(i)), n(-1), id); });
            return e.exprStmt(helper("fieldError", err, layout(), id, n(names.length), mark()));
          });
          body.push(e.whileStmt(more(), e.block([set(num, mark(), r("saveMark")), dispatch, set(num, fid(), next())])));
          for (let i = 0; i < masks.length; i++) {
            const mask = masks[i]!;
            if (!mask.required) continue;
            const base = i * 30;
            const kinds = fields.slice(base, base + 30).map(f => plan.expected(f.m.type));
            const missing = e.binary(num, BOP_BIT_AND, e.unary(num, UOP_BIT_NOT, mask.seen()), n(mask.required));
            body.push(e.ifStmt(e.binary(bool, BOP_NE, e.binary(num, BOP_BIT_AND, mask.seen(), n(mask.required)), n(mask.required)),
              e.exprStmt(rt("MissingField", layout(), n(base), missing, s(kinds.join(" ")), global ? e.litUndef(undef) : r("saveMark")))));
          }
          const props = fields.map(f => {
            const val = f.m.required ? e.typeAssert(f.m.type, ASSERT_AS, f.value()) : f.value();
            return e.objProp(e.internStr(f.m.name), val, f.m.required ? f.m.type : f.tmp);
          });
          const obj = local(body, "result", ty, e.objectLit(ty, props));
          for (const f of fields) if (f.m.omit) body.push(e.ifStmt(f.absent(), e.exprStmt(rt("Omit", obj(), s(f.m.name)))));
          if (extra) body.push(e.exprStmt(rt("Finish", extra(), obj())));
          body.push(ret(obj()));
          return;
        }
        case "scalar": {
          const { width } = p;
          const method = { string: "readString", boolean: "readBool", number: width?.kind === "float" ? "readFloat" : "readInteger", null: "readNull", bigint: "readInteger" }[p.kind];
          const given = width === undefined ? [] : widthOf(width);
          const value = { string: str, boolean: bool, number: num, null: e.internPrimitiveType(TY_NULL), bigint: e.internPrimitiveType(TY_BIGINT) }[p.kind];
          const scalar = () => scalarCall(c(), method, given, value);
          if (width?.checked) {
            const mark = local(body, "start", num, r("saveMark")), v = scalar();
            const checked = width.kind === "float" ? fit("fitFloat", v, mark()) : p.kind === "bigint" ? fit("fitBigInt", v, e.litBool(bool, width.kind === "signed"), mark())
              : fit("fitInteger", v, n(width.bits!), e.litBool(bool, width.kind === "signed"), mark());
            body.push(ret(e.typeAssert(ty, ASSERT_AS, checked)));
            return;
          }
          if (p.literal !== undefined) {
            const mark = local(body, "start", num, r("saveMark"));
            const v = local(body, "value", any, scalar());
            body.push(e.ifStmt(e.binary(bool, BOP_NE, v(), literal(p.literal)), e.block([e.exprStmt(r("restoreMark", mark())), fail(String(p.literal))])), ret(e.typeAssert(ty, ASSERT_AS, v())));
          } else body.push(ret(scalar()));
        }
        }
      });
    }
    function decode(receiver: Node, input: Node) {
      if (global) {
        return generate(helperName("__fromJson$", id, options), [{ name: "text", type: str }], id, (body, args) => {
          const cursor = rt("Reader", args[0]!());
          body.push(ret(reader(id, tir.typeOf(cursor), options)(cursor)));
        })(input);
      }
      const cursor = factory(receiver, "reader", input);
      const ct = tir.typeOf(cursor);
      return generate(helperName("__decode$", id, options), [{ name: "reader", type: ct }], id, (body, args) => {
        const result = local(body, "decoded", id, reader(id, ct, options)(args[0]!()));
        body.push(e.exprStmt(invoke(args[0]!(), "finish")), ret(result()));
      })(cursor);
    }
    function writer(ty: Ty, cursor: Ty, opts: typeof empty, discriminant?: string): Call {
      const params = [{ name: "writer", type: cursor }, { name: "value", type: ty }];
      if (discriminant !== undefined) params.push({ name: "discriminant", type: any });
      const name = discriminant === undefined ? helperName("__writeSerde$", ty, opts)
        : named("__writeTagged$", discriminant.length + ":" + discriminant + source(ty, opts));
      return generate(name, params,
        e.internPrimitiveType(TY_VOID), (body, args) => {
          const c = args[0]!, v = args[1]!;
          const send = (method: string, ...xs: Node[]) => e.exprStmt(invoke(c(), method, ...xs));
          // A value no union arm accepts must never leave a truncated document.
          const noArm = (what: string) => e.exprStmt(failSerde("a value matching a union arm (" + what + ")", n(0)));
          const write = (child: Ty, value: Node) => e.exprStmt(writer(child, cursor, empty)(c(), value));
          const literalGuard = (into: Node[], lits: Literal[] | undefined) => {
            if (!lits) return;
            const seen = local(into, "litValue", any, v());
            into.push(e.ifStmt(matchesNone(seen, lits), noArm("literal")));
          };
          const p = writePlan(ty, opts, discriminant, global);
          switch (p.tag) {
          case "bytes": body.push(send("writeBytes", v())); return;
          case "url": case "temporal": body.push(send("writeString", invoke(v(), "toString"))); return;
          case "set": {
            const list = e.internArrayType(p.element);
            body.push(write(list, e.typeAssert(list, ASSERT_AS, helper("values", v()))));
            return;
          }
          case "map": {
            const keys = local(body, "keys", e.internArrayType(str), e.typeAssert(e.internArrayType(str), ASSERT_AS, helper("values", invoke(v(), "keys"))));
            const size = () => e.prop(num, keys(), e.internStr("length"));
            const index = local(body, "index", num, n(0));
            const key = () => e.elem(str, keys(), index());
            const elem = p.value;
            const lits = p.keys;
            const step: Node[] = [];
            if (lits) checkMapKey(step, key, lits, n(0));
            step.push(send("writeKey", key()), write(elem, e.typeAssert(elem, ASSERT_AS, invoke(v(), "get", key()))),
              set(num, index(), add(index(), n(1))));
            body.push(send("beginMap", size()), e.whileStmt(lt(index(), size()), e.block(step)), send("endMap"));
            return;
          }
          case "scalar":
            if (p.literal !== undefined) literalGuard(body, [p.literal]);
            if (p.kind === "null") body.push(send("writeNull"));
            else {
              const { width } = p, signed = () => e.litBool(bool, width?.kind === "signed");
              const value = p.kind === "bigint" && width?.checked ? fit("fitBigInt", v(), signed(), n(0)) : v();
              body.push(e.exprStmt(scalarCall(c(), { number: width?.kind === "float" ? "writeFloat" : "writeInteger", string: "writeString", boolean: "writeBool", bigint: "writeInteger" }[p.kind], [value, ...width === undefined ? [] : widthOf(width)], e.internPrimitiveType(TY_VOID))));
            }
            return;
          case "array": {
            const size = () => e.prop(num, v(), e.internStr("length"));
            const index = local(body, "index", num, n(0));
            body.push(send("beginArray", size()), e.whileStmt(lt(index(), size()), e.block([
              write(p.element, e.elem(p.element, v(), index())), set(num, index(), add(index(), n(1))),
            ])), send("endArray"));
            return;
          }
          case "tuple": {
            const size = () => e.prop(num, v(), e.internStr("length"));
            body.push(send("beginArray", size()));
            p.elements.forEach((el, i) => {
              checkPlan(el.error);
              body.push(e.ifStmt(lt(n(i), size()), write(el.type, e.elem(el.type, v(), n(i)))));
            });
            body.push(send("endArray"));
            return;
          }
          case "any":
            body.push(e.exprStmt(helper("writeAny", c(), v())));
            return;
          case "dict": {
            const keys = local(body, "keys", e.internArrayType(str), e.typeAssert(e.internArrayType(str), ASSERT_AS, helper("keys", v())));
            const size = () => e.prop(num, keys(), e.internStr("length"));
            const index = local(body, "index", num, n(0));
            const key = () => e.elem(str, keys(), index());
            const { value: elem, maySkip } = p;
            const loopBody: Node[] = [];
            if (maySkip) {
              const val = local(loopBody, "val", any, helper("prop", v(), key()));
              loopBody.push(e.ifStmt(e.binary(bool, BOP_NE, val(), e.litUndef(undef)), e.block([
                send("writeKey", key()), write(elem, e.typeAssert(elem, ASSERT_AS, val())),
              ])));
            } else {
              loopBody.push(send("writeKey", key()), write(elem, e.typeAssert(elem, ASSERT_AS, helper("prop", v(), key()))));
            }
            loopBody.push(set(num, index(), add(index(), n(1))));
            body.push(send("beginMap", maySkip ? n(-1) : size()), e.whileStmt(lt(index(), size()), e.block(loopBody)), send("endMap"));
            return;
          }
          case "object": {
            const { fields: members, index, dynamic } = p;
            // Snapshot in declaration order before counting. An accessor may change
            // this or another field, including its presence, on the next read.
            const values = members.map(m => local(body, "field", m.type, m.selected
              ? e.typeAssert(m.type, ASSERT_AS, args[2]!()) : e.prop(m.type, v(), e.internStr(m.name))));
            let extensionValues: (() => Node) | undefined;
            let extras: (() => Node) | undefined;
            let size = n(dynamic ? -1 : members.length);
            const reservedNames = () => {
              checkPlan(p.layoutError);
              return [table(p.reserved), n(p.count)];
            };
            if (index !== undefined) {
              const keys = local(body, "keys", e.internArrayType(str), helper("dynamicKeys", v(), ...reservedNames(), e.litBool(bool, false)));
              const items = e.internArrayType(any);
              extras = local(body, "extensions", items, e.arrayLit(items, []));
              extensionValues = local(body, "extensionValues", items, e.arrayLit(items, []));
              const i = local(body, "keyIndex", num, n(0));
              const key = () => e.elem(str, keys(), i());
              const step: Node[] = [];
              const item = local(step, "item", any, helper("prop", v(), key()));
              const keep = e.block([e.exprStmt(rt("Push", extras(), key())), e.exprStmt(rt("Push", extensionValues(), item()))]);
              step.push(p.maySkip ? e.ifStmt(e.binary(bool, BOP_NE, item(), e.litUndef(undef)), keep) : keep,
                set(num, i(), add(i(), n(1))));
              body.push(e.whileStmt(lt(i(), e.prop(num, keys(), e.internStr("length"))), e.block(step)));
              size = e.prop(num, extras(), e.internStr("length"));
              members.forEach((m, j) => {
                const present = m.omit
                  ? e.cond(num, e.binary(bool, BOP_NE, values[j]!(), e.litUndef(undef)), n(1), n(0)) : n(1);
                size = add(size, present);
              });
            } else if (p.unknown === "preserve") {
              const keys = helper("extras", v(), ...reservedNames());
              extras = local(body, "extensions", tir.typeOf(keys), keys);
              if (!dynamic) size = e.cond(num, eq(extras(), e.litUndef(undef)), size,
                add(n(members.length), e.prop(num, extras(), e.internStr("length"))));
            }
            body.push(send("beginMap", size));
            for (let j = 0; j < members.length; j++) {
              const m = members[j]!;
              checkPlan(m.error);
              const key = m.wire;
              const value = values[j]!;
              const convert = m.converted ? converter(opts, m, "toWire") : undefined;
              const wire = convert?.wire ?? m.type;
              const field = e.block([
                member(cursor, "writeKeyRaw") && /^[a-zA-Z0-9_$-]+$/.test(key) ? send("writeKeyRaw", s('"' + key + '":')) : send("writeKey", s(key)),
                write(wire, convert ? convert.call(value()) : value()),
              ]);
              body.push(m.omit ?
                e.ifStmt(e.binary(bool, BOP_NE, value(), e.litUndef(undef)), field) : field);
            }
            if (extras && index !== undefined && extensionValues) {
              const at = local(body, "dynIndex", num, n(0));
              const elem = index;
              const key = () => e.typeAssert(str, ASSERT_AS, e.elem(any, extras!(), at()));
              body.push(e.whileStmt(lt(at(), e.prop(num, extras(), e.internStr("length"))), e.block([
                send("writeKey", key()), write(elem, e.typeAssert(elem, ASSERT_AS, e.elem(any, extensionValues(), at()))),
                set(num, at(), add(at(), n(1))),
              ])));
            } else if (extras) body.push(e.exprStmt(helper("writeExtras", c(), v(), extras())));
            body.push(send("endMap"));
            return;
          }
          case "error": case "nullable": case "union": {
            const writeArm = (child: Ty, value: Node) => e.exprStmt(writer(child, cursor, opts)(c(), value));
            if (p.undef) body.push(e.ifStmt(eq(v(), e.litUndef(undef)), e.exprStmt(failSerde("wire value", n(0)))));
            if (p.tag === "error") {
              if (p.literal !== undefined) literalGuard(body, [p.literal]);
              return checkPlan(p.error);
            }
            if (p.tag === "nullable") {
              if (p.null) body.push(e.ifStmt(eq(v(), e.litNull(e.internPrimitiveType(TY_NULL))), e.block([send("writeNull"), e.returnStmt()])));
              body.push(writeArm(p.inner, e.typeAssert(p.inner, ASSERT_AS, v())));
              return;
            }
            const tag = p.groups.length > 1 ? local(body, "tag", num, helper("tagOf", v())) : undefined;
            const guard = (code: number, stmts: Node[]) =>
              tag ? e.ifStmt(eq(tag(), n(code)), e.block([...stmts, e.returnStmt()])) : e.block(stmts);
            for (const { kind, code, arms, literals, direct } of p.groups) {
              if (kind !== "array" && kind !== "object") {
                // A direct guard precedes the write. In a tagged branch the write node is built first.
                if (direct) literalGuard(body, literals);
                const stmt = kind === "null" ? send("writeNull")
                  : kind === "boolean" ? send("writeBool", e.typeAssert(bool, ASSERT_AS, v()))
                  : kind === "number" ? send("writeFloat", e.typeAssert(num, ASSERT_AS, v()), bits(64))
                  : kind === "string" ? send("writeString", e.typeAssert(str, ASSERT_AS, v()))
                  : send("writeInteger", e.typeAssert(e.internPrimitiveType(TY_BIGINT), ASSERT_AS, v()));
                if (direct) body.push(stmt);
                else {
                  const into: Node[] = [];
                  literalGuard(into, literals);
                  body.push(guard(code, [...into, stmt]));
                }
              } else if (arms.length === 1) {
                body.push(guard(code, [writeArm(arms[0]!, e.typeAssert(arms[0]!, ASSERT_AS, v()))]));
              } else if (kind === "array") {
                const elemTags = plan.elementTags(arms);
                const arrBlock: Node[] = [];
                const list = local(arrBlock, "arr", e.internArrayType(any), e.typeAssert(e.internArrayType(any), ASSERT_AS, v()));
                arrBlock.push(e.ifStmt(eq(e.prop(num, list(), e.internStr("length")), n(0)),
                  e.block([send("beginArray", n(0)), send("endArray"), e.returnStmt()])));
                const etag = local(arrBlock, "etag", num, helper("tagOf", e.elem(any, list(), n(0))));
                arms.forEach((m, i) => arrBlock.push(e.ifStmt(eq(etag(), n(elemTags[i]!)),
                  e.block([writeArm(m, e.typeAssert(m, ASSERT_AS, v())), e.returnStmt()]))));
                arrBlock.push(noArm("array element"));
                body.push(guard(code, arrBlock));
              } else {
                const { field, values } = plan.writeDiscriminant(arms, opts);
                const objBlock: Node[] = [];
                const selected = local(objBlock, "discriminant", any, e.prop(any, v(), e.internStr(field)));
                arms.forEach((m, i) => objBlock.push(e.ifStmt(eq(selected(), literal(values[i]!)),
                  e.block([e.exprStmt(writer(m, cursor, opts, field)(c(), e.typeAssert(m, ASSERT_AS, v()), selected())), e.returnStmt()]))));
                objBlock.push(noArm("object discriminant"));
                body.push(guard(code, objBlock));
              }
            }
            if (tag) body.push(noArm("type tag"));
          }
          }
        });
    }
    function encode(receiver: Node, value: Node, output: Ty) {
      // The generated function takes the original values in source order.
      // Construct the writer inside it, after argument evaluation.
      const params: { name: string; type: Ty }[] = global || staticFormat ? [] : [{ name: "format", type: ft }];
      params.push({ name: "value", type: id });
      const encodeInto = generate(helperName("__encode$", id, options), params, output, (body, args) => {
        const init = global ? rt("Writer") : factory(staticFormat ? NO_NODE : args[0]!(), "writer");
        const cursor = tir.typeOf(init);
        const dest = local(body, "writer", cursor, init);
        body.push(e.exprStmt(writer(id, cursor, options)(dest(), args[args.length - 1]!())), ret(invoke(dest(), "finish")));
      });
      const coerced = tir.typeOf(value) === id ? value : e.typeAssert(id, ASSERT_AS, value);
      return global || staticFormat ? encodeInto(coerced) : encodeInto(receiver, coerced);
    }
    function safe(receiver: Node, input: Node, output: Ty) {
      const fn = e.internFuncType([{ params: [], returnType: id }]);
      return e.typeAssert(output, ASSERT_AS, helper("safe", e.closure(fn, [], () => decode(receiver, input))));
    }
    // Even a statically resolved format is an argument read at the site.
    const atSite = (value: Node) => staticFormat ? e.seq(result, format, value) : value;
    if (op === "decode") return atSite(decode(format, argument));
    if (op === "encode") return atSite(encode(format, argument, result));
    if (op === "safeDecode") {
      return e.withArguments(result, [format, argument], read => safe(read(0), read(1), result));
    }
    function codecObject(receiver: () => Node) {
      const props: Node[] = [];
      for (const [i, method] of codecMethods.entries()) {
        if (!(demand & (1 << i))) continue;
        const fn = member(result, method);
        const row = fn && callable(fn);
        if (!fn || !row) continue;
        const output = row.signatures[0]!.returnType;
        const closure = e.closure(fn, ["input"], get => method === "encode" ? encode(receiver(), get(0), output)
          : method === "safeDecode" ? safe(receiver(), get(0), output) : decode(receiver(), get(0)));
        props.push(e.objProp(e.internStr(method), closure, fn));
      }
      return e.objectLit(result, props);
    }
    // Capture a dynamic format once at codec creation for all methods.
    if (staticFormat) return atSite(codecObject(() => NO_NODE));
    return generate(named("__codec$", source(id, options) + "|" + t.keyOf(result) + "|" + demand),
      [{ name: "format", type: ft }], result, (body, args) => body.push(ret(codecObject(args[0]!))))(format);
  }

  return { plan, empty, specialize, optionsAt: (node: Node) => optionsOf(tir, t, node) };
}
