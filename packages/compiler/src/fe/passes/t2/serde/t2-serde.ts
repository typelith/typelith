// Specialize after user macros, before ordinary call resolution. Concrete
// receiver types let T5 bind the same methods as handwritten cursor code.
import { prepareRuntimeArguments } from "../../../shared/eval-order.ts";
import { CheckedNameHashes } from "../../../../hir/shared/hash.ts";
import { asBindingId, asStrId, asNodeId, makeDefKey, makeModuleKey, splitDefKey, NO_BIND, NO_NODE, type DefRef, type DefKey, type LocalTypeId as Ty, type NodeId as Node } from "../../../../hir/ids.ts";
import { createTirFinalizeCtx, type ExternalTypeResolver } from "../../../../hir/macro/macro-api.ts";
import { cloneHirSubtree, createTirBuilder, forEachChild, readCallArgAt, readCallArgCount, readCallTypeArgAt, readCallTypeArgCount, readSliceAt, readSliceLen } from "../../../../hir/tree/ops.ts";
import { AOP_ASSIGN, ASSERT_AS, HK_OBJECT_LIT, HK_OBJ_PROP, HK_PROP, BOP_ADD, BOP_BIT_AND, BOP_BIT_OR, BOP_EQ, BOP_LT, BOP_NE, LOP_AND, TK_ARROW_FN, TK_CALL, TK_FN_EXPR, TK_IDENT, TK_SPREAD, TK_TYPE_ASSERT, TK_VAR_STMT, UOP_BIT_NOT, VAR_CONST, VAR_LET } from "../../../../hir/schema.ts";
import { BIND_CATCH, BIND_CONST, BIND_FUNC, BIND_PARAM, DECL_FUNC, DECL_GLOBAL, type WorkSeg } from "../../../../hir/tree/segment.ts";
import { libPathOfExpr } from "../../../assemble/stdlib.ts";
import type { LocalProgramTypeContext } from "../../../assemble/type-import.ts";
import type { RawDiag } from "../../../base.ts";
import { createSerdePlanner, checkPlan, type Literal } from "./serde-plan.ts";
import { optionsOf, Unsupported } from "./serde-options.ts";
import type { ProgramIndex } from "../../../assemble/program.ts";
import { resolveStaticClassMethodDeclInProgram } from "../../t5/t5-members.ts";
import type { StdBindEnv } from "../../t5/t5-stdbind.ts";

export function expandSerde(w: WorkSeg, program: ProgramIndex, env: StdBindEnv, ctx: LocalProgramTypeContext,
  resolver: ExternalTypeResolver, diags: RawDiag[], file: string, resolve: (node: Node) => DefKey | undefined): number {
  const api = makeModuleKey("std", "src/lith/serde-api.ts");
  const key = ["JSON", "parse"].join(".");
  const impl = env.index.lib.get(key);
  if (!impl) return 0;
  const mod = splitDefKey(impl.def).moduleKey;
  const t = w.types;
  const e = createTirFinalizeCtx({ work: w, collections: [], typeTable: t, resolver }).editor;
  const num = t.internNumber(), str = t.internString(), bool = t.internBoolean(), any = t.internUnknown();
  const undef = t.internUndefined();
  const n = (x: number) => e.litNum(num, x);
  const s = (x: string) => e.litStr(str, x);
  const eq = (x: Node, y: Node) => e.binary(bool, BOP_EQ, x, y);
  const add = (x: Node, y: Node) => e.binary(num, BOP_ADD, x, y);
  const lt = (x: Node, y: Node) => e.binary(bool, BOP_LT, x, y);
  const set = (ty: Ty, x: Node, v: Node) => e.exprStmt(e.assign(ty, AOP_ASSIGN, x, v));
  const rt = (name: string, ...args: Node[]) => e.callDef(makeDefKey(mod, "__json" + name), args);
  const helper = (name: string, ...args: Node[]) => e.callDef(makeDefKey(api, "__" + name), args);
  const failSerde = (what: string, offset: Node) =>
    e.callDef(makeDefKey(makeModuleKey("std", "src/lith/serde-cursor.ts"), "failSerde"), [s("$"), s(what), offset]);
  const plan = createSerdePlanner(t, ctx, env, any, "deferred");
  const { member, callable, readPlan, writePlan } = plan;
  function invoke(obj: Node, method: string, ...args: Node[]) {
    const ty = member(w.typeOf(obj), method);
    const fn = ty && callable(ty);
    if (!ty || !fn) throw new Unsupported("missing method " + method + " on " + t.canonKeyOf(w.typeOf(obj)));
    return e.call(fn.signatures[0]!.returnType, e.prop(ty, obj, w.internStr(method)), args);
  }
  const literal = (v: Literal) =>
    typeof v === "string" ? s(v) : typeof v === "number" ? n(v) : e.litBool(bool, v);
  // Short-circuit on the first match. Keep the tree shallow for large literal unions.
  function matchesNone(value: () => Node, lits: readonly Literal[], lo = 0, hi = lits.length): Node {
    if (hi === lo) return e.litBool(bool, true);
    if (hi === lo + 1) return e.binary(bool, BOP_NE, value(), literal(lits[lo]!));
    const mid = (lo + hi) >>> 1;
    return e.logical(bool, LOP_AND, matchesNone(value, lits, lo, mid), matchesNone(value, lits, mid, hi));
  }
  type Call = (...args: Node[]) => Node;
  const generated = new Map<string, Call>();
  const prelude: Node[] = [];
  const tables = new Map<string, () => Node>();
  // Recursive references are local to one expansion until every child has
  // validated. A rejected site publishes no declaration, cache entry or root.
  const emitted: Node[] = [];
  const pending = new Map<string, Call>();
  const layouts = new Map<string, () => Node>();
  const publish: (() => void)[] = [];
  const builder = createTirBuilder(w);
  function stagedBinding(name: string, type: Ty, kind: number) {
    const reads: Node[] = [];
    let binding = NO_BIND;
    const label = w.internStr(name);
    return {
      read: (): Node => {
        if (binding !== NO_BIND) return e.ident(type, binding, label);
        const node = builder.ident(type, NO_BIND, label);
        reads.push(node);
        return node;
      },
      bind: (owner: DefRef) => {
        binding = w.addBind(name, type, kind, owner);
        for (const node of reads) w.setSlotA(node, binding);
        reads.length = 0;
      },
    };
  }
  // Generated helper names end in the CanonHash64 of what they are specialized for, checked for collisions over the
  // module: `generated` / `tables` would hand one specialization's helper to the other.
  const helperHashes = new CheckedNameHashes("serde helper name");
  const named = (prefix: string, source: string): string => prefix + helperHashes.hash(source);
  // A module constant shared by the generated functions: each use reads it.
  function shared(name: string, init: () => Node): Node {
    const hit = tables.get(name) ?? layouts.get(name);
    if (hit) return hit();
    const value = init();
    const ty = w.typeOf(value);
    const slot = stagedBinding(name, ty, BIND_CONST);
    layouts.set(name, slot.read);
    publish.push(() => {
      slot.bind(w.addDecl(name, name, DECL_GLOBAL, ty));
      prelude.push(e.varStmt(VAR_CONST, slot.read(), value));
      tables.set(name, slot.read);
    });
    return slot.read();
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
    return rt("Fields", e.arrayLit(t.internArray(str), names.map(s)), e.arrayLit(t.internArray(num), entries));
  });
  // One written converter serves every arm of a union. A function literal is evaluated once, any other expression where it is
  // used, as if written there.
  function converter(opts: typeof empty, m: { name: string; type: Ty }, method: "fromWire" | "toWire") {
    const field = m.name;
    const fn = opts.codecs.get(field)!.get(method)!;
    const { wire, result } = plan.converterTypes(w.typeOf(fn), method, m.type);
    const literal = w.is(fn, TK_ARROW_FN) || w.is(fn, TK_FN_EXPR);
    const read = () => literal ? shared(named("__with$", opts.key + field.length + ":" + field + method), () => fn) : cloneHirSubtree(w, fn);
    return { wire, call: (arg: Node) => e.call(result, read(), [arg]) };
  }
  function generate(name: string, params: {name: string; type: Ty}[], result: Ty,
    build: (body: Node[], args: (() => Node)[]) => void): Call {
    const cached = generated.get(name) ?? pending.get(name);
    if (cached) return cached;
    const sig = t.internFunc([{ params, returnType: result }]);
    const fn = stagedBinding(name, sig, BIND_FUNC);
    const call: Call = (...args) => e.call(result, fn.read(), args);
    pending.set(name, call);
    const args = params.map(p => stagedBinding(p.name, p.type, BIND_PARAM));
    const body: Node[] = [];
    build(body, args.map(a => a.read));
    const block = e.block(body);
    publish.push(() => {
      const ref = w.addDecl(name, name, DECL_FUNC, sig, 0, block);
      fn.bind(ref);
      for (const arg of args) arg.bind(ref);
      emitted.push(e.funcDecl(ref, block, args.map(a => a.read())));
      generated.set(name, call);
    });
    return call;
  }
  function local(body: Node[], label: string, ty: Ty, init: Node) {
    const b = w.addBind(label, ty);
    const get = () => e.ident(ty, b, w.internStr(label));
    body.push(e.varStmt(VAR_LET, get(), init));
    return get;
  }
  const ret = (x: Node) => e.returnStmt(x);
  const empty = optionsOf(w);
  function specialize(id: Ty, format: Node, options: typeof empty, op: string, argument: Node, result: Ty, demand: number) {
    const global = format === NO_NODE;
    const formatDef = global ? undefined : resolve(format);
    const ft = global ? str : w.typeOf(format);
    let staticFormat: DefKey | undefined;
    if (formatDef && splitDefKey(formatDef).moduleKey === api) {
      const classes = new Map([["json", "Json"], ["json5", "Json5"], ["toml", "Toml"], ["cbor", "Cbor"], ["yaml", "Yaml"], ["dotenv", "Dotenv"]]);
      const cls = classes.get(splitDefKey(formatDef).declPath);
      if (cls) staticFormat = makeDefKey(api, cls);
    }
    const formatKey = global ? makeDefKey(mod, "JsonTapeReader") : staticFormat ?? t.canonKeyOf(ft);
    const source = (ty: Ty, opts: typeof empty) => t.canonKeyOf(ty) + "|" + formatKey + "|" + opts.key;
    const helperName = (prefix: string, ty: Ty, opts: typeof empty) => named(prefix, source(ty, opts));
    if (!global && !staticFormat) plan.requireFormat(ft, formatKey);
    // Statements rejecting a key outside the literal set; `offset` is the failure position node.
    function checkMapKey(into: Node[], key: () => Node, lits: string[], offset: Node) {
      into.push(e.ifStmt(matchesNone(key, lits), e.exprStmt(helper("keyError",
        key(), s("map key " + lits.map(l => '"' + l + '"').join(" | ")), offset))));
    }
    function staticCall(cls: DefKey, method: string, args: Node[]) {
      const decl = resolveStaticClassMethodDeclInProgram(program, cls, method);
      if (!decl) throw new Unsupported("no static " + method + " on " + cls);
      const ty = ctx.importType(decl.moduleKey, decl.localTypeId);
      const fn = callable(ty);
      if (!fn) throw new Unsupported("expected format factory");
      const bind = e.importValue(cls);
      const receiver = e.ident(w.getBind(bind).typeId, bind, w.internStr(splitDefKey(cls).declPath));
      return e.call(fn.signatures[0]!.returnType, e.prop(ty, receiver, w.internStr(method)), args);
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
          const bind = w.addBind("cause", any, BIND_CATCH);
          return e.tryStmt(e.block([stmt]), e.catchClause(bind, NO_NODE, e.block([
            onError(e.ident(any, bind, w.internStr("cause"))),
          ])));
        }
        const p = readPlan(ty, opts, global);
        // Root options reach every arm of a union. Containers below still use none.
        const readArm = (child: Ty) => reader(child, cursor, opts)(c());
        switch (p.tag) {
        case "bytes": body.push(ret(r("readBytes"))); return;
        case "url": body.push(ret(helper("url", r("readString")))); return;
        case "temporal": body.push(ret(staticCall(p.def!, "from", [r("readString")]))); return;
        case "set": body.push(ret(e.typeAssert(ty, ASSERT_AS, helper("set", read(t.internArray(p.element)))))); return;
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
                  branch.push(e.tryStmt(e.block([ret(readArm(m))]), e.catchClause(w.addBind("error", any, BIND_CATCH), NO_NODE,
                    e.block([e.exprStmt(r("restoreMark", mark()))]))));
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
          const element = p.tag === "array" ? p.element : t.internUnion(p.elements.map(el => el.type));
          const mutable = t.internArray(element);
          const array = local(body, "array", mutable, e.arrayLit(mutable, []));
          const push = (el: Ty) => {
            const stmt = e.exprStmt(rt("Push", array(), read(el)));
            return global ? stmt : guarded(stmt, err => e.exprStmt(helper("indexError", err,
              e.prop(num, array(), w.internStr("length")), r("saveMark"))));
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
            const tmp = fallback ? m.type : t.internUnion([m.type, undef]);
            const value = local(body, m.name, tmp, fallback ? cloneHirSubtree(w, fallback) : e.litUndef(undef));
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
            return e.objProp(w.internStr(f.m.name), val, f.m.required ? f.m.type : f.tmp);
          });
          const obj = local(body, "result", ty, e.objectLit(ty, props));
          for (const f of fields) if (f.m.omit) body.push(e.ifStmt(f.absent(), e.exprStmt(rt("Omit", obj(), s(f.m.name)))));
          if (extra) body.push(e.exprStmt(rt("Finish", extra(), obj())));
          body.push(ret(obj()));
          return;
        }
        case "scalar": {
          const method = { string: "readString", boolean: "readBool", number: "readF64", null: "readNull", bigint: "readBigInt" }[p.kind];
          if (p.literal !== undefined) {
            const mark = local(body, "start", num, r("saveMark"));
            const v = local(body, "value", any, r(method));
            body.push(e.ifStmt(e.binary(bool, BOP_NE, v(), literal(p.literal)), e.block([e.exprStmt(r("restoreMark", mark())), fail(String(p.literal))])), ret(e.typeAssert(ty, ASSERT_AS, v())));
          } else body.push(ret(r(method)));
        }
        }
      });
    }
    function decode(receiver: Node, input: Node) {
      if (global) {
        return generate(helperName("__fromJson$", id, options), [{ name: "text", type: str }], id, (body, args) => {
          const cursor = rt("Reader", args[0]!());
          body.push(ret(reader(id, w.typeOf(cursor), options)(cursor)));
        })(input);
      }
      const cursor = factory(receiver, "reader", input);
      const ct = w.typeOf(cursor);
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
        t.internVoid(), (body, args) => {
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
            const list = t.internArray(p.element);
            body.push(write(list, e.typeAssert(list, ASSERT_AS, helper("values", v()))));
            return;
          }
          case "map": {
            const keys = local(body, "keys", t.internArray(str), e.typeAssert(t.internArray(str), ASSERT_AS, helper("values", invoke(v(), "keys"))));
            const size = () => e.prop(num, keys(), w.internStr("length"));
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
            else body.push(send({ number: "writeF64", string: "writeString", boolean: "writeBool", bigint: "writeBigInt" }[p.kind], v()));
            return;
          case "array": {
            const size = () => e.prop(num, v(), w.internStr("length"));
            const index = local(body, "index", num, n(0));
            body.push(send("beginArray", size()), e.whileStmt(lt(index(), size()), e.block([
              write(p.element, e.elem(p.element, v(), index())), set(num, index(), add(index(), n(1))),
            ])), send("endArray"));
            return;
          }
          case "tuple": {
            const size = () => e.prop(num, v(), w.internStr("length"));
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
            const keys = local(body, "keys", t.internArray(str), e.typeAssert(t.internArray(str), ASSERT_AS, helper("keys", v())));
            const size = () => e.prop(num, keys(), w.internStr("length"));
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
              ? e.typeAssert(m.type, ASSERT_AS, args[2]!()) : e.prop(m.type, v(), w.internStr(m.name))));
            let extensionValues: (() => Node) | undefined;
            let extras: (() => Node) | undefined;
            let size = n(dynamic ? -1 : members.length);
            const reservedNames = () => {
              checkPlan(p.layoutError);
              return [table(p.reserved), n(p.count)];
            };
            if (index !== undefined) {
              const keys = local(body, "keys", t.internArray(str), helper("dynamicKeys", v(), ...reservedNames(), e.litBool(bool, false)));
              const items = t.internArray(any);
              extras = local(body, "extensions", items, e.arrayLit(items, []));
              extensionValues = local(body, "extensionValues", items, e.arrayLit(items, []));
              const i = local(body, "keyIndex", num, n(0));
              const key = () => e.elem(str, keys(), i());
              const step: Node[] = [];
              const item = local(step, "item", any, helper("prop", v(), key()));
              const keep = e.block([e.exprStmt(rt("Push", extras(), key())), e.exprStmt(rt("Push", extensionValues(), item()))]);
              step.push(p.maySkip ? e.ifStmt(e.binary(bool, BOP_NE, item(), e.litUndef(undef)), keep) : keep,
                set(num, i(), add(i(), n(1))));
              body.push(e.whileStmt(lt(i(), e.prop(num, keys(), w.internStr("length"))), e.block(step)));
              size = e.prop(num, extras(), w.internStr("length"));
              members.forEach((m, j) => {
                const present = m.omit
                  ? e.cond(num, e.binary(bool, BOP_NE, values[j]!(), e.litUndef(undef)), n(1), n(0)) : n(1);
                size = add(size, present);
              });
            } else if (p.unknown === "preserve") {
              const keys = helper("extras", v(), ...reservedNames());
              extras = local(body, "extensions", w.typeOf(keys), keys);
              if (!dynamic) size = e.cond(num, eq(extras(), e.litUndef(undef)), size,
                add(n(members.length), e.prop(num, extras(), w.internStr("length"))));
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
              body.push(e.whileStmt(lt(at(), e.prop(num, extras(), w.internStr("length"))), e.block([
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
              if (p.null) body.push(e.ifStmt(eq(v(), e.litNull(t.internNull())), e.block([send("writeNull"), e.returnStmt()])));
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
                  : kind === "number" ? send("writeF64", e.typeAssert(num, ASSERT_AS, v()))
                  : kind === "string" ? send("writeString", e.typeAssert(str, ASSERT_AS, v()))
                  : send("writeBigInt", e.typeAssert(t.internBigInt(), ASSERT_AS, v()));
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
                const list = local(arrBlock, "arr", t.internArray(any), e.typeAssert(t.internArray(any), ASSERT_AS, v()));
                arrBlock.push(e.ifStmt(eq(e.prop(num, list(), w.internStr("length")), n(0)),
                  e.block([send("beginArray", n(0)), send("endArray"), e.returnStmt()])));
                const etag = local(arrBlock, "etag", num, helper("tagOf", e.elem(any, list(), n(0))));
                arms.forEach((m, i) => arrBlock.push(e.ifStmt(eq(etag(), n(elemTags[i]!)),
                  e.block([writeArm(m, e.typeAssert(m, ASSERT_AS, v())), e.returnStmt()]))));
                arrBlock.push(noArm("array element"));
                body.push(guard(code, arrBlock));
              } else {
                const { field, values } = plan.writeDiscriminant(arms, opts);
                const objBlock: Node[] = [];
                const selected = local(objBlock, "discriminant", any, e.prop(any, v(), w.internStr(field)));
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
        const cursor = w.typeOf(init);
        const dest = local(body, "writer", cursor, init);
        body.push(e.exprStmt(writer(id, cursor, options)(dest(), args[args.length - 1]!())), ret(invoke(dest(), "finish")));
      });
      const coerced = w.typeOf(value) === id ? value : e.typeAssert(id, ASSERT_AS, value);
      return global || staticFormat ? encodeInto(coerced) : encodeInto(receiver, coerced);
    }
    function safe(receiver: Node, input: Node, output: Ty) {
      const fn = t.internFunc([{ params: [], returnType: id }]);
      return e.typeAssert(output, ASSERT_AS, helper("safe", e.closure(fn, [], () => decode(receiver, input))));
    }
    // Even a statically resolved format is an argument read at the site.
    const atSite = (value: Node) => staticFormat ? e.seq(result, format, value) : value;
    if (op === "decode") return atSite(decode(format, argument));
    if (op === "encode") return atSite(encode(format, argument, result));
    if (op === "safeDecode") {
      return prepareRuntimeArguments(w, e, result, [format, argument], read => safe(read(0), read(1), result));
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
        props.push(e.objProp(w.internStr(method), closure, fn));
      }
      return e.objectLit(result, props);
    }
    // Capture a dynamic format once at codec creation for all methods.
    if (staticFormat) return atSite(codecObject(() => NO_NODE));
    return generate(named("__codec$", source(id, options) + "|" + t.canonKeyOf(result) + "|" + demand),
      [{ name: "format", type: ft }], result, (body, args) => body.push(ret(codecObject(args[0]!))))(format);
  }

  const count = visitSerdeSites(w, env, plan, empty, diags, file, resolve, false,
    (site, id, opts, op, global, arg, demand) => {
      e.withOrigin(site, () => {
        const value = specialize(id, global ? NO_NODE : arg(0), opts, op,
          global ? arg(0) : op === "codec" ? NO_NODE : arg(1), w.typeOf(site), demand);
        for (const commit of publish) commit();
        e.replaceNode(site, value);
      });
    }, () => {
      publish.length = 0;
      pending.clear();
      layouts.clear();
    });
  if (prelude.length || emitted.length) w.setRoots([...prelude, ...Array.from(w.roots, asNodeId), ...emitted]);
  return count;
}

const codecMethods = ["decode", "safeDecode", "encode"];

// Keep postorder and lazy resolution: native expansion may replace a child before visiting its parent.
export function visitSerdeSites(w: WorkSeg, env: StdBindEnv, plan: ReturnType<typeof createSerdePlanner>,
  empty: ReturnType<typeof optionsOf>, diags: RawDiag[], file: string, resolve: (node: Node) => DefKey | undefined,
  checkValues: boolean, visit: (site: Node, id: Ty, opts: typeof empty, op: string, global: boolean,
    arg: (index: number) => Node, demand: number) => void, cleanup?: () => void): number {
  const api = makeModuleKey("std", "src/lith/serde-api.ts");
  const surface = makeModuleKey("lith", "serde");
  const key = ["JSON", "parse"].join(".");
  // Only fresh ordered literals are exact. A variable can have extra properties or a hidden toJSON.
  function staticObject(node: Node): boolean {
    return w.is(node, HK_OBJECT_LIT) && plan.staticObject(w.typeOf(node), readSliceLen(w, node), i => {
      const prop = readSliceAt(w, node, i);
      return w.is(prop, HK_OBJ_PROP) ? w.strings.get(asStrId(w.slotB(prop))) : undefined;
    });
  }
  // The calls still in the tree: a macro may have replaced one, whose nodes stay in the table.
  // Only direct calls on a fresh codec or a private const let us omit methods.
  // An export, alias, mutation, computed access or other escape needs the full object.
  const allMethods = (1 << codecMethods.length) - 1;
  const uses = new Uint8Array(w.bindCount + 1);
  const exported = new Set<number>();
  for (let i = 0; i < w.exportCount; i++) exported.add(w.getExport(i).targetDef);
  function calledMethod(parent: Node, outer: Node): number {
    if (!parent || !outer || !w.is(parent, HK_PROP) || !w.is(outer, TK_CALL) || w.slotA(outer) !== parent) return allMethods;
    const index = codecMethods.indexOf(w.strings.get(asStrId(w.slotB(parent))));
    return index < 0 ? allMethods : 1 << index;
  }
  const operation = (node: Node) => {
    const def = resolve(node);
    const target = def && splitDefKey(def);
    return target && (target.moduleKey === api || target.moduleKey === surface) &&
      ["decode", "safeDecode", "encode", "codec"].includes(target.declPath) ? target.declPath : undefined;
  };
  const sites: { site: Node; parent: Node; outer: Node }[] = [];
  const seen = new Set<Node>();
  const collect = (node: Node, parent = NO_NODE, outer = NO_NODE): void => {
    if (node === NO_NODE || seen.has(node)) return;
    seen.add(node);
    if (w.is(node, TK_IDENT) && !(parent && w.is(parent, TK_VAR_STMT) && w.slotA(parent) === node)) {
      const bind = w.slotA(node);
      uses[bind] = uses[bind]! | calledMethod(parent, outer);
    }
    if (checkValues && (w.is(node, TK_IDENT) || w.is(node, HK_PROP))) {
      const op = operation(node);
      const caller = parent && w.is(parent, TK_TYPE_ASSERT) ? outer : parent;
      if (op && !(caller && w.is(caller, TK_CALL) && w.slotA(caller) === (caller === parent ? node : parent))) {
        const pos = w.posOf(node);
        diags.push({ code: "TSS0016", message: op + " requires a static type", file, utf8Pos: pos, utf8End: pos });
      }
    }
    forEachChild(w, node, child => collect(child, node, parent));
    if (w.is(node, TK_CALL)) sites.push({ site: node, parent, outer });
  };
  for (let i = 0; i < w.rootCount(); i++) collect(w.rootAt(i));
  for (let i = 0; i < w.declCount; i++) collect(w.getDecl(i).bodyNode);
  let count = 0;
  for (const { site, parent, outer } of sites) {
    const argc = readCallArgCount(w, site);
    const callee = asNodeId(w.slotA(site));
    const path = !checkValues && argc === 1 ? libPathOfExpr(w, callee, env.libModules) : undefined;
    const stringify = path === ["JSON", "stringify"].join(".") && staticObject(readCallArgAt(w, site, 0));
    const global = path === key || stringify;
    const op = global ? stringify ? "encode" : "decode" : operation(callee);
    if (!op) continue;
    const arg = (i: number) => readCallArgAt(w, site, i);
    try {
      const index = global || op === "codec" ? 1 : 2;
      if (argc < index || argc > index + (global ? 0 : 1)) throw new Unsupported("unexpected argument count");
      for (let i = 0; i < argc; i++) if (w.is(arg(i), TK_SPREAD)) throw new Unsupported("spread arguments");
      const id = stringify ? w.typeOf(arg(0)) : readCallTypeArgCount(w, site) ? readCallTypeArgAt(w, site, 0) : op === "encode" ? w.typeOf(arg(1)) : w.typeOf(site);
      if (global && plan.generic(id)) continue;
      const opts = argc > index ? optionsOf(w, arg(index)) : empty;
      let demand = allMethods;
      if (op === "codec" && parent) {
        demand = calledMethod(parent, outer);
        if (w.is(parent, TK_VAR_STMT) && w.slotB(parent) === site && (w.flagsOf(parent) & 0x7) === VAR_CONST) {
          const target = asNodeId(w.slotA(parent));
          if (w.is(target, TK_IDENT)) {
            const bind = asBindingId(w.slotA(target));
            if (bind && !exported.has(w.getBind(bind).ownerOrDef)) demand = uses[bind] || allMethods;
          }
        }
      }
      visit(site, id, opts, op, global, arg, demand);
      count++;
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      const pos = Math.max(0, w.posOf(site));
      diags.push({ code: "TSS0016", message: (global ? "JSON reader: " : "serde: ") + err.message, file, utf8Pos: pos, utf8End: pos });
    } finally {
      cleanup?.();
    }
  }
  return count;
}
