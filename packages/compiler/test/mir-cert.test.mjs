// mir-cert-verify.gen.ts (formal/LithFormal/EngineMirCert): each rule's counterexample is rejected and the compliant shape passes, plus the time of the dev pipeline's exit certificate.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { TypeTable, TY_DELAYED, TY_NUMBER, TY_STRING, TY_UNDEFINED, TY_UNION, TY_UNKNOWN, TY_VOID } from "../src/hir/types/types.ts";
import { lowerModuleMir1, instantiateModuleDev } from "../src/mir/pipeline/dev-pipeline.ts";
import {
  BIRTH_SKIP_ZCT, BIRTH_REGISTER_ZCT, F_CALLEE_PROVEN, F_CHECKED, F_PROVEN, F_RT_COUNTS, MTY_INT, MTY_NUMBER, MTY_STRING, MTY_UNDEFINED, MTY_UNKNOWN,
  OP_ALLOC_STACK, OP_CALL, OP_CALL_CLOSURE, OP_CLASS_NEW, OP_CLOSURE_MAKE, OP_CONST_NUM, OP_CONST_STR, OP_CONVERT_CHECK, OP_FIELD_GET,
  OP_FIELD_SET, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_OBJ_NEW, OP_RC_DEC, OP_RC_INC, OP_REP_BOX, OP_REP_UNBOX,
  PROOF_ALLOC, PROOF_FIELD, PROOF_PARAM, PROOF_PATH, REP_BOOL, REP_F32, REP_F64, REP_I32, REP_I64, REP_REF, REP_VALUE, VK_PARAM,
} from "../src/mir/ir/ops.ts";
import {
  ARG_NO_ESCAPE, ARG_NO_REF_WRITE, CERT_BIRTH, CERT_CALLEE, CERT_OK, CERT_RETURN, CERT_STACK, CERT_UNBOX, STACK_FRAME_WORDS,
  STACK_OBJECT_SLOTS, STACK_OBJECTS_MAX, certFailureWith, gcVerifyMirInstanceCertWith, paramUseOk, returnTypeUnconstrained,
} from "../src/mir/verification/mir-cert-verify.gen.ts";
import { targetFacts } from "../src/util/target.ts";
import { peepholeDrc } from "../src/mir/legalization/m4-peephole-drc.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { certBody, certOraclesOf, certifyFunc } from "../src/mir/verification/verify.ts";
import { NO_TYPES, lazyFunc } from "./support/mir.mjs";
import { FIXTURES, compileSource } from "./support/front-end.mjs";

/** A typed (non-raw) program type id; NO_TYPES makes it constrained. */
const T_NUM_FN_RESULT = 7;
/** Another typed program type id (the probes only need it to differ from T_NUM_FN_RESULT). */
const T_STRING = 5;

function newFunc(paramCount = 1, types = NO_TYPES) {
  const t = lazyFunc(paramCount, types);
  const { mod, body, b, params, fn } = t;
  for (const p of params) body.setValueRep(p, REP_VALUE);
  const emit = (code, rep, a, bb, subop = 0, flags = 0, type = 1) => {
    const r = b.emit(code, type, a, bb, subop, flags);
    if (r >= 0) body.setValueRep(r, rep);
    return r;
  };
  const problems = () => certifyFunc(mod, fn(), types);
  return { mod, body, b, params, emit, problems, fn };
}

/**
 * A hand-built CertBody with all 14 keys in `instTables`'s order: certBody's own hidden class, so these probes do not turn the
 * generated verifier's property sites polymorphic and skew the timing test below (a missing optional key reads as undefined).
 */
const certOf = (f) => ({
  insts: f.insts, values: f.values, blocks: f.blocks, extra: f.extra, order: f.order, orderBlock: f.orderBlock,
  liveBlocks: f.liveBlocks, params: f.params, useInsts: f.useInsts, useSlots: f.useSlots, useValues: f.useValues,
  paramSummary: f.paramSummary, useSummary: f.useSummary, pointerWidth: f.pointerWidth,
});

/** Every oracle refuses unless the test supplies it: the strict entry trusts no flag. */
const REFUSE = {
  top: () => false,
  retSub: () => false,
  callableType: () => false,
  repFits: () => false,
  narrow: () => false,
};

/** The production entry with the MIR's own field tiers and complete shapes: the rule semantics of certFailureWith. */
const entry = (cert, top, retSub, callableType, repFits, narrow) => gcVerifyMirInstanceCertWith(cert, top, retSub, callableType, repFits, narrow,
  (i) => (cert.insts[4 * i] >>> 8) & 255, () => true);
/** The rows (certFailureWith) and the production entry with explicit oracles: the code per layout position. */
function strict(t, oracles = {}, extraCert = {}) {
  const { top, retSub, callableType, repFits, narrow } = { ...REFUSE, ...oracles };
  const cert = { ...certBody(t.fn()), ...extraCert };
  const codes = [];
  for (let k = 0; k < cert.order.length; k++) {
    codes.push(certFailureWith(cert, top, retSub, callableType, repFits, narrow, k));
  }
  return { codes, ok: entry(cert, top, retSub, callableType, repFits, narrow) };
}

const has = (problems, text) => assert.ok(problems.some((p) => p.includes(text)), problems.join("\n") || "(certificate accepted)");

describe("Engine-MirCert producer mutations", () => {
  const types = new TypeTable();
  const str = types.internString();
  const num = types.internNumber();
  const fun = types.internFunc([{ params: [], returnType: str }]);
  const key = "test:m.ts#returnsString";
  for (const proof of [PROOF_ALLOC, PROOF_PARAM, PROOF_PATH]) {
    it(`P${proof} checks producer, proof id, types, representations and flags independently`, () => {
      function check(change) {
        const t = newFunc(1, types);
        const { body, emit, mod } = t;
        const p = t.params[0];
        body.setValueType(p, proof === PROOF_PARAM ? str : types.internUnknown());
        if (proof === PROOF_PARAM) body.setValueRep(p, REP_REF);
        const source = proof === PROOF_ALLOC ? emit(OP_CONST_STR, REP_REF, mod.internString("x"), 0, 0, 0, str) : p;
        const v = proof === PROOF_PATH ? emit(OP_CONVERT_CHECK, REP_VALUE, p, str, 0, 0, str)
          : emit(OP_REP_BOX, REP_VALUE, source, -1, 0, 0, str);
        const r = emit(OP_REP_UNBOX, REP_REF, v, -1, proof, F_PROVEN, str);
        t.b.ret(-1);
        change?.(body, source, v, r);
        const problems = t.problems();
        if (change) has(problems, "rep.unbox without");
        else assert.deepEqual(problems, []);
      }
      check();
      check((b, s, v) => b.setValueType(v, num));
      check((b, s, v) => b.setValueRep(v, REP_REF));
      check((b, s, v) => b.setValueDef(v, 99));
      check((b, s, v, r) => b.setValueType(r, num));
      check((b, s, v, r) => b.setValueRep(r, REP_F64));
      check((b, s, v, r) => b.setOp(b.valueDef(r), OP_REP_UNBOX, proof === PROOF_PATH ? PROOF_PARAM : PROOF_PATH));
      for (const flag of [0, F_CHECKED, F_CHECKED | F_PROVEN]) {
        check((b, s, v, r) => b.setFlags(b.valueDef(r), flag));
      }
      if (proof === PROOF_PATH) {
        check((b, s, v) => b.setB(b.valueDef(v), num));
      } else {
        check((b, s) => b.setValueDef(s, 99));
        check((b, s) => b.setValueType(s, num));
        check((b, s) => b.setValueRep(s, REP_F64));
        check((b, s, v, r) => { for (const x of [s, v, r]) b.setValueType(x, num); });
        check((b, s, v, r) => { b.setValueRep(s, REP_F64); b.setValueRep(r, REP_F64); });
      }
    });
  }

  it("P3 cannot use a number check as evidence for a boxed i64 load", () => {
    const t = newFunc();
    const v = t.emit(OP_CONVERT_CHECK, REP_VALUE, t.params[0], MTY_INT, 0, 0, MTY_INT);
    t.emit(OP_REP_UNBOX, REP_I64, v, -1, PROOF_PATH, F_PROVEN, MTY_INT);
    t.b.ret(-1);
    assert.deepEqual(strict(t, { repFits: () => true }).codes, [CERT_OK, CERT_UNBOX]);
    has(t.problems(), "rep.unbox without");
  });

  it("P4 replays the field owner, name, target, representation and result type", () => {
    const t = newFunc(0, types);
    const cls = t.mod.internDef("test:m.ts#Point");
    const name = t.mod.internString("label");
    const obj = t.emit(OP_CLASS_NEW, REP_REF, cls, BIRTH_REGISTER_ZCT);
    const get = t.emit(OP_FIELD_GET, REP_VALUE, obj, t.body.allocExtra([cls, name]), 0, 0, str);
    const r = t.emit(OP_REP_UNBOX, REP_REF, get, -1, PROOF_FIELD, F_PROVEN, str);
    t.b.ret(-1);
    const narrowField = (owner, field, rep, target) =>
      owner === "test:m.ts#Point" && field === "label" && rep === REP_REF && target === undefined;
    const check = () => certifyFunc(t.mod, t.fn(), types, { narrowField });
    assert.deepEqual(check(), []);
    const i = t.body.valueDef(r);
    const j = t.body.valueDef(get);
    const old = t.body.b(j);
    for (const pair of [[99, name], [cls, 99]]) {
      t.body.setB(j, t.body.allocExtra(pair));
      has(check(), "rep.unbox without");
    }
    t.body.setB(j, old);
    t.body.setB(i, cls);
    has(check(), "rep.unbox without");
    t.body.setB(i, -1);
    t.body.setValueRep(r, REP_F64);
    has(check(), "rep.unbox without");
    t.body.setValueRep(r, REP_REF);
    t.body.setValueType(r, num);
    has(check(), "rep.unbox without");
    t.body.setValueType(r, str);
    t.body.setFlags(i, 0);
    has(check(), "rep.unbox without");
    t.body.setFlags(i, F_PROVEN);
    assert.deepEqual(check(), []);
  });

  it("a checked callee must test the function type it claims", () => {
    const t = newFunc(1, types);
    const f = t.emit(OP_CONVERT_CHECK, REP_REF, t.params[0], fun, 0, 0, fun);
    t.emit(OP_CALL_CLOSURE, REP_VALUE, f, t.body.allocExtra([0]), 0, F_CALLEE_PROVEN, MTY_UNKNOWN);
    t.b.ret(-1);
    assert.deepEqual(t.problems(), []);
    t.body.setB(t.body.valueDef(f), str);
    has(t.problems(), "F_CALLEE_PROVEN");
    t.body.setValueType(f, str);
    has(t.problems(), "F_CALLEE_PROVEN");
  });

  it("a changing return oracle cannot make rejection disappear on diagnostic replay", () => {
    const t = newFunc(0, types);
    const f = t.emit(OP_CLOSURE_MAKE, REP_REF, t.mod.internDef(key), t.body.allocExtra([BIRTH_REGISTER_ZCT, 0]), 0, 0, fun);
    t.emit(OP_CALL_CLOSURE, REP_VALUE, f, t.body.allocExtra([0]), 0, F_CALLEE_PROVEN, num);
    t.b.ret(-1);
    let calls = 0;
    has(certifyFunc(t.mod, t.fn(), types, { retSub: () => ++calls > 1 }), "without a reproducible diagnostic");
    assert.equal(calls, 2);
    calls = 0;
    has(certifyFunc(t.mod, t.fn(), types, { retSub: () => {
      if (++calls === 1) return false;
      throw new Error("replay");
    } }), "diagnostic replay failed: Error: replay");
    t.body.setA(t.body.valueDef(f), 99);
    has(certifyFunc(t.mod, t.fn(), types, { retSub: () => true }), "without a return guard");
  });

  it("class checks cannot unbox a scalar, bare stores cannot claim runtime counting", () => {
    const t = newFunc();
    const def = t.mod.internDef("test:m.ts#C");
    t.emit(OP_REP_UNBOX, REP_F64, t.params[0], def, 0, F_CHECKED);
    t.emit(OP_GLOBAL_SET, 0, def, t.params[0], 0, F_RT_COUNTS);
    t.b.ret(-1);
    has(t.problems(), "rep.unbox without");
    has(t.problems(), "invalid producer");
  });
});

describe("mir-cert-verify: R1 / R1′ unbox evidence", () => {
  it("an unbox without check or proof is rejected, one with a tag check passes", () => {
    const t = newFunc();
    t.emit(OP_REP_UNBOX, REP_F64, t.params[0], -1);
    t.b.ret(-1);
    has(t.problems(), "rep.unbox without a tag check");
    const ok = newFunc();
    ok.emit(OP_REP_UNBOX, REP_F64, ok.params[0], -1, 0, F_CHECKED);
    ok.b.ret(-1);
    assert.deepEqual(ok.problems(), []);
  });

  it("F_PROVEN must point at evidence visible in the body: P1 boxed allocation passes; a boxed parameter is not P1; P4 onward all rejected", () => {
    const types = new TypeTable();
    const t = newFunc(1, types);
    const obj = t.emit(OP_CLASS_NEW, REP_REF, t.mod.internDef("test:m.ts#C"), BIRTH_REGISTER_ZCT, 0, 0, types.internClass("test:m.ts#C", []));
    const boxed = t.emit(OP_REP_BOX, REP_VALUE, obj, 0);
    t.emit(OP_REP_UNBOX, REP_REF, boxed, -1, PROOF_ALLOC, F_PROVEN);
    t.b.ret(-1);
    assert.deepEqual(t.problems(), []);

    const bad = newFunc();
    bad.emit(OP_REP_UNBOX, REP_REF, bad.params[0], -1, PROOF_ALLOC, F_PROVEN);
    bad.emit(OP_REP_UNBOX, REP_REF, bad.params[0], -1, PROOF_PATH, F_PROVEN);
    bad.emit(OP_REP_UNBOX, REP_REF, bad.params[0], -1, 4, F_PROVEN);
    bad.b.ret(-1);
    assert.equal(bad.problems().filter((p) => p.includes("rep.unbox without")).length, 3, bad.problems().join("\n"));
  });

  it("the unbox source must be Value and the target a narrow representation", () => {
    const t = newFunc();
    const n = t.emit(OP_CONST_NUM, REP_F64, 0, 0);
    t.emit(OP_REP_UNBOX, REP_F64, n, -1, 0, F_CHECKED);
    t.b.ret(-1);
    has(t.problems(), "rep.unbox without");
  });

  // three probes where evidence exists but does not match the unbox target must be rejected by the certificate; the same shapes with matching evidence pass.
  it("P1: unboxing to f64 by F_PROVEN | PROOF_ALLOC after boxing const.str is rejected (result representation / type must match the boxed source)", () => {
    const t = newFunc();
    const s = t.emit(OP_CONST_STR, REP_REF, 0, 0, 0, 0, T_STRING);
    const boxed = t.emit(OP_REP_BOX, REP_VALUE, s, 0);
    t.emit(OP_REP_UNBOX, REP_F64, boxed, -1, PROOF_ALLOC, F_PROVEN);
    t.b.ret(-1);
    has(t.problems(), "rep.unbox without");
    assert.deepEqual(strict(t, { repFits: () => true }).codes, [CERT_OK, CERT_OK, CERT_UNBOX]);
    const ok = newFunc();
    const s2 = ok.emit(OP_CONST_STR, REP_REF, ok.mod.internString("x"), 0, 0, 0, MTY_STRING);
    const boxed2 = ok.emit(OP_REP_BOX, REP_VALUE, s2, 0, 0, 0, MTY_STRING);
    ok.emit(OP_REP_UNBOX, REP_REF, boxed2, -1, PROOF_ALLOC, F_PROVEN, MTY_STRING);
    ok.b.ret(-1);
    assert.deepEqual(ok.problems(), []);
  });

  it("P3: unboxing the result of convert.check(string) to f64 by PROOF_PATH is rejected; only the checked type and representations repFits accepts pass", () => {
    const t = newFunc();
    const checked = t.emit(OP_CONVERT_CHECK, REP_VALUE, t.params[0], T_STRING, 0, 0, T_STRING);
    t.emit(OP_REP_UNBOX, REP_F64, checked, -1, PROOF_PATH, F_PROVEN);
    t.b.ret(-1);
    has(t.problems(), "rep.unbox without");
    assert.deepEqual(strict(t, { repFits: () => true }).codes, [CERT_OK, CERT_UNBOX]);
    const ok = newFunc();
    const c2 = ok.emit(OP_CONVERT_CHECK, REP_VALUE, ok.params[0], T_STRING, 0, 0, T_STRING);
    ok.emit(OP_REP_UNBOX, REP_REF, c2, -1, PROOF_PATH, F_PROVEN, T_STRING);
    ok.b.ret(-1);
    const fits = [];
    const stringIsRef = (type, rep) => { fits.push([type, rep]); return type === T_STRING && rep === REP_REF; };
    assert.equal(strict(ok, { repFits: stringIsRef }).ok, true);
    assert.deepEqual(fits.at(-1), [T_STRING, REP_REF]);
    assert.deepEqual(strict(ok).codes, [CERT_OK, CERT_UNBOX], "a representation repFits refuses is rejected");
  });

  it("P2: unboxing a boxed REP_REF parameter to bool by PROOF_PARAM is rejected; back to REP_REF and the parameter type passes", () => {
    const t = newFunc(2);
    t.body.setValueRep(t.params[1], REP_REF);
    const boxed = t.emit(OP_REP_BOX, REP_VALUE, t.params[1], 0);
    t.emit(OP_REP_UNBOX, REP_BOOL, boxed, -1, PROOF_PARAM, F_PROVEN);
    t.b.ret(-1);
    has(t.problems(), "rep.unbox without");
    const ok = newFunc(2);
    ok.body.setValueRep(ok.params[1], REP_REF);
    ok.body.setValueType(ok.params[1], MTY_STRING);
    const boxed2 = ok.emit(OP_REP_BOX, REP_VALUE, ok.params[1], 0, 0, 0, MTY_STRING);
    ok.emit(OP_REP_UNBOX, REP_REF, boxed2, -1, PROOF_PARAM, F_PROVEN, MTY_STRING);
    ok.b.ret(-1);
    assert.deepEqual(ok.problems(), []);
  });
});

describe("mir-cert-verify: return guard of a non-devirtualized call.closure", () => {
  const callee = (t) => {
    const unboxed = t.emit(OP_REP_UNBOX, REP_REF, t.params[0], -1, 0, F_CHECKED);
    return [unboxed, t.body.allocExtra([0])];
  };

  it("a typed result with neither guard nor proof is rejected; a raw result (MTY_UNKNOWN) passes", () => {
    const t = newFunc();
    const [f, args] = callee(t);
    t.emit(OP_CALL_CLOSURE, REP_VALUE, f, args, 0, 0, T_NUM_FN_RESULT);
    t.b.ret(-1);
    has(t.problems(), "without a return guard");
    const ok = newFunc();
    const [g, args2] = callee(ok);
    ok.emit(OP_CALL_CLOSURE, REP_VALUE, g, args2, 0, 0, MTY_UNKNOWN);
    ok.b.ret(-1);
    assert.deepEqual(ok.problems(), []);
  });

  it("a return needs no guard only when the callee is a known closure and retSub proves its declared return a subtype of the result type (strict entry)", () => {
    const t = newFunc();
    const g = t.mod.internDef("test:m.ts#g");
    const clo = t.emit(OP_CLOSURE_MAKE, REP_REF, g, t.body.allocExtra([BIRTH_REGISTER_ZCT, 0]));
    t.emit(OP_CALL_CLOSURE, REP_VALUE, clo, t.body.allocExtra([0]), 0, F_PROVEN, T_NUM_FN_RESULT);
    t.b.ret(-1);
    const asked = [];
    const retSub = (def, type) => { asked.push([def, type]); return true; };
    assert.equal(strict(t, { retSub }).ok, true);
    assert.ok(asked.length > 0 && asked.every(([def, type]) => def === g && type === T_NUM_FN_RESULT), "retSub gets the closure's function slot and the result type");
    const bad = newFunc();
    const [f, args] = callee(bad);
    bad.emit(OP_CALL_CLOSURE, REP_VALUE, f, args, 0, F_PROVEN, T_NUM_FN_RESULT);
    bad.b.ret(-1);
    has(bad.problems(), "without a return guard");
  });

  // counterexample: a known closure declared to return string, the call result marked number, convert.check removed.
  // The bit on the call only says "callee callable"; the return proof is rechecked by the certificate through retSub: when retSub says not a subtype CERT_RETURN must be reported.
  it("a known closure returns string, the result is marked number, no convert.check: the strict entry reports CERT_RETURN when retSub is false", () => {
    const t = newFunc();
    const clo = t.emit(OP_CLOSURE_MAKE, REP_REF, t.mod.internDef("test:m.ts#returnsString"), t.body.allocExtra([BIRTH_REGISTER_ZCT, 0]));
    t.emit(OP_CALL_CLOSURE, REP_VALUE, clo, t.body.allocExtra([0]), 0, F_PROVEN, T_NUM_FN_RESULT);
    t.b.ret(-1);
    const r = strict(t, { retSub: () => false });
    assert.equal(r.ok, false);
    assert.deepEqual(r.codes, [CERT_OK, CERT_RETURN]);
  });

  const returnTypes = [
    undefined,
    { tag: TY_VOID },                            // 1
    { tag: TY_UNDEFINED },                       // 2
    { tag: TY_NUMBER },                          // 3
    { tag: TY_STRING },                          // 4
    { tag: TY_UNKNOWN },                         // 5
    { tag: TY_UNION, members: [1, 2] },          // 6
    { tag: TY_UNION, members: [3, 2] },          // 7
    { tag: TY_UNION, members: [3, 1] },          // 8
    { tag: TY_UNION, members: [4, 1] },          // 9
    { tag: TY_DELAYED, resolved: 1 },            // 10
    { tag: TY_DELAYED, resolved: 5 },            // 11
    { tag: TY_DELAYED, resolved: 8 },            // 12
  ];
  const returnTypeLookup = { getType: (id) => returnTypes[id] };
  for (const [label, resultType, expected] of [
    ["void", 1, CERT_OK],
    ["unknown", 5, CERT_OK],
    ["undefined", 2, CERT_RETURN],
    ["void | undefined", 6, CERT_RETURN],
    ["number | undefined", 7, CERT_RETURN],
    ["number | void", 8, CERT_RETURN],
    ["string | void", 9, CERT_RETURN],
    ["delayed void", 10, CERT_OK],
    ["delayed unknown", 11, CERT_OK],
    ["delayed number | void", 12, CERT_RETURN],
  ]) {
    it(`unguarded call.closure returning ${label}`, () => {
      const t = newFunc();
      t.emit(OP_CALL_CLOSURE, REP_VALUE, t.params[0], t.body.allocExtra([0]), 0, 0, resultType);
      t.b.ret(-1);
      const top = (id) => returnTypeUnconstrained(returnTypeLookup, id);
      assert.deepEqual(strict(t, { top }), { codes: [expected], ok: expected === CERT_OK });
    });
  }

  it("calleeProvenOk: an F_PROVEN callee must be a closure object; a forged callable VK_PARAM (REP_VALUE, or callableType not accepted) is rejected", () => {
    const call = (rep) => {
      const t = newFunc();
      t.body.setValueRep(t.params[0], rep);
      t.emit(OP_CALL_CLOSURE, REP_VALUE, t.params[0], t.body.allocExtra([0]), 0, F_PROVEN, MTY_UNKNOWN);
      t.b.ret(-1);
      return t;
    };
    assert.deepEqual(strict(call(REP_VALUE), { callableType: () => true }).codes, [CERT_CALLEE]);
    assert.deepEqual(strict(call(REP_REF), { callableType: () => false }).codes, [CERT_CALLEE]);
    assert.equal(strict(call(REP_REF), { callableType: (type) => type === MTY_NUMBER }).ok, true);
    // verify.ts calls the strict entry directly (rejecting unproven callees via CERT_CALLEE)
    has(call(REP_VALUE).problems(), "F_CALLEE_PROVEN");
    // a closure allocation is callable whatever the oracle says
    const t = newFunc();
    const clo = t.emit(OP_CLOSURE_MAKE, REP_REF, t.mod.internDef("test:m.ts#g"), t.body.allocExtra([BIRTH_REGISTER_ZCT, 0]));
    t.emit(OP_CALL_CLOSURE, REP_VALUE, clo, t.body.allocExtra([0]), 0, F_CALLEE_PROVEN, MTY_UNKNOWN);
    t.b.ret(-1);
    assert.equal(strict(t).ok, true);
  });
});

describe("mir-cert-verify: DRC, Birth and uncounted handover", () => {
  it("only nonallocating boxing may intervene between a birth and its retain", () => {
    for (const width of [32, 64, undefined]) for (const rep of [REP_I64, REP_I32, REP_REF, REP_F32, REP_F64, REP_BOOL]) {
      const t = newFunc();
      t.body.setValueRep(t.params[0], rep);
      const obj = t.emit(OP_OBJ_NEW, REP_REF, BIRTH_REGISTER_ZCT, t.body.allocExtra([0, 0]));
      t.emit(OP_REP_BOX, REP_VALUE, t.params[0], -1);
      t.emit(OP_RC_INC, 0, obj, -1);
      t.b.ret(-1);
      const pure = rep !== REP_I64 && (rep !== REP_I32 || width === 64);
      const fn = t.fn();
      const why = `width=${width} rep=${rep}`;
      assert.equal(peepholeDrc({ func: fn }, width), Number(pure), why);
      const oracles = { stackView: { target: width && targetFacts(width) } };
      assert.deepEqual(certifyFunc(t.mod, fn, NO_TYPES, oracles), [], why);
      t.body.setA(t.body.valueDef(obj), BIRTH_SKIP_ZCT);
      assert.equal(strict(t, {}, { pointerWidth: width }).codes[0], pure ? CERT_OK : CERT_BIRTH, why);
      const errors = certifyFunc(t.mod, fn, NO_TYPES, oracles);
      if (pure) assert.deepEqual(errors, [], why);
      else has(errors, "Birth 1 without a paired rc.inc");
    }
  });

  it("an rc.inc whose operand cannot be a heap reference (f64) is rejected", () => {
    const t = newFunc();
    const n = t.emit(OP_CONST_NUM, REP_F64, 0, 0);
    t.emit(OP_RC_INC, 0, n, 0);
    t.b.ret(-1);
    has(t.problems(), "rc.* on a value that cannot be a heap reference");
  });

  it("rejects retired Birth codes even with a paired increment", () => {
    for (const birth of [2, 3]) {
      const t = newFunc();
      const obj = t.emit(OP_CLASS_NEW, REP_REF, t.mod.internDef("test:m.ts#C"), birth);
      t.emit(OP_RC_INC, 0, obj, 0);
      t.b.ret(-1);
      assert.equal(strict(t).codes[0], CERT_BIRTH);
      has(t.problems(), `invalid Birth ${birth}`);
    }
  });

  it("Birth = 1 without an immediately following paired rc.inc is rejected; passes when rc.inc of the result follows", () => {
    const t = newFunc();
    t.emit(OP_CLASS_NEW, REP_REF, t.mod.internDef("test:m.ts#C"), BIRTH_SKIP_ZCT);
    t.b.ret(-1);
    has(t.problems(), "Birth 1 without a paired rc.inc right after the allocation");
    const ok = newFunc();
    const obj = ok.emit(OP_CLASS_NEW, REP_REF, ok.mod.internDef("test:m.ts#C"), BIRTH_SKIP_ZCT);
    ok.emit(OP_RC_INC, 0, obj, 0);
    ok.b.ret(-1);
    assert.deepEqual(ok.problems(), []);
  });

  it("a bare global.set writing Value without write barrier is rejected; global.get old → rc.inc new → write → rc.dec old passes", () => {
    const g = (t) => t.mod.internDef("test:m.ts#g");
    const t = newFunc();
    t.emit(OP_GLOBAL_SET, 0, g(t), t.params[0]);
    t.b.ret(-1);
    has(t.problems(), "without the rc.inc / old-value rc.dec write barrier");
    const ok = newFunc();
    const old = ok.emit(OP_GLOBAL_GET, REP_VALUE, g(ok), 0);
    ok.emit(OP_RC_INC, 0, ok.params[0], 0);
    ok.emit(OP_GLOBAL_SET, 0, g(ok), ok.params[0]);
    ok.emit(OP_RC_DEC, 0, old, 0);
    ok.b.ret(-1);
    assert.deepEqual(ok.problems(), []);
    // releasing something other than the overwritten old value: rejected
    const wrong = newFunc();
    wrong.emit(OP_GLOBAL_GET, REP_VALUE, g(wrong), 0);
    wrong.emit(OP_RC_INC, 0, wrong.params[0], 0);
    wrong.emit(OP_GLOBAL_SET, 0, g(wrong), wrong.params[0]);
    wrong.emit(OP_RC_DEC, 0, wrong.params[0], 0);
    wrong.b.ret(-1);
    has(wrong.problems(), "write barrier");
  });

  it("a Value initial value of obj.new without the following rc.inc is rejected", () => {
    const t = newFunc();
    t.emit(OP_OBJ_NEW, REP_REF, BIRTH_REGISTER_ZCT, t.body.allocExtra([0, 1, t.params[0]]));
    t.b.ret(-1);
    has(t.problems(), "initialising Value write without its rc.inc");
    const ok = newFunc();
    ok.emit(OP_OBJ_NEW, REP_REF, BIRTH_REGISTER_ZCT, ok.body.allocExtra([0, 1, ok.params[0]]));
    ok.emit(OP_RC_INC, 0, ok.params[0], 0);
    ok.b.ret(-1);
    assert.deepEqual(ok.problems(), []);
  });

  it("field.set not through the self-counting entry (missing F_RT_COUNTS) is rejected", () => {
    const t = newFunc();
    const obj = t.emit(OP_CLASS_NEW, REP_REF, t.mod.internDef("test:m.ts#C"), BIRTH_REGISTER_ZCT);
    t.emit(OP_FIELD_SET, 0, obj, t.body.allocExtra([0, 0, t.params[0]]));
    t.b.ret(-1);
    has(t.problems(), "without F_RT_COUNTS");
    const ok = newFunc();
    const o2 = ok.emit(OP_CLASS_NEW, REP_REF, ok.mod.internDef("test:m.ts#C"), BIRTH_REGISTER_ZCT);
    ok.emit(OP_FIELD_SET, 0, o2, ok.body.allocExtra([0, 0, ok.params[0]]), 0, F_RT_COUNTS);
    ok.b.ret(-1);
    assert.deepEqual(ok.problems(), []);
  });

  it("an exception edge into a block whose parameter is not Value (1-count handover) is rejected", () => {
    const t = newFunc();
    const handler = t.b.newBlock();
    const exc = t.b.addExplicitParam(handler, MTY_UNDEFINED);
    t.body.setValueRep(exc, REP_F64);
    t.body.setUnwindBlock(t.b.cur, handler);
    t.b.ret(-1);
    t.b.sealBlock(handler);
    t.b.cur = handler;
    t.b.ret(-1);
    has(t.problems(), "exception edge");
    t.body.setValueRep(exc, REP_VALUE);
    assert.deepEqual(t.problems(), []);
  });

  it("P4 (PROOF_FIELD = 4): field.get passes when narrow accepts it, unaccepted or proof > 4 rejected", () => {
    const t = newFunc();
    const cls = t.mod.internDef("test:m.ts#Point");
    const obj = t.emit(OP_CLASS_NEW, REP_REF, cls, BIRTH_REGISTER_ZCT);
    const fld = t.emit(OP_FIELD_GET, REP_VALUE, obj, t.body.allocExtra([cls, 42]), 0, 0, MTY_NUMBER);
    t.emit(OP_REP_UNBOX, REP_F64, fld, cls, PROOF_FIELD, F_PROVEN, MTY_NUMBER);
    t.b.ret(-1);
    assert.deepEqual(strict(t).codes, [CERT_OK, CERT_OK, CERT_UNBOX]);
    assert.equal(strict(t, { narrow: (c, n, r, target) => c === cls && n === 42 && r === REP_F64 && target === cls }).ok, true);

    const bad = newFunc();
    const cls2 = bad.mod.internDef("test:m.ts#Point");
    const o2 = bad.emit(OP_CLASS_NEW, REP_REF, cls2, BIRTH_REGISTER_ZCT);
    const f2 = bad.emit(OP_FIELD_GET, REP_VALUE, o2, bad.body.allocExtra([cls2, 42]), 0, 0, MTY_NUMBER);
    bad.emit(OP_REP_UNBOX, REP_F64, f2, cls2, 5, F_PROVEN, MTY_NUMBER);
    bad.b.ret(-1);
    assert.deepEqual(strict(bad, { narrow: () => true }).codes, [CERT_OK, CERT_OK, CERT_UNBOX]);
  });

  it("alloc.stack (CERT_STACK): out-of-range slot counts and escaping uses are rejected; restricted field.get passes", () => {
    const VK_INST = 1;
    const makeStackCert = (slots, useTable) => certOf({
      insts: new Int32Array([
        OP_ALLOC_STACK, 0, 1, slots,
        OP_FIELD_GET, 1, 0, 0,
      ]),
      values: new Int32Array([
        VK_INST | (REP_REF << 8), 1, 0, 0,
        VK_INST | (REP_VALUE << 8), 1, 1, 0,
      ]),
      blocks: new Int32Array([0, -1, -1, 0, 0, 0]),
      extra: new Int32Array([1, 0]),
      order: new Int32Array([0, 1]),
      orderBlock: new Int32Array([0, 0]),
      liveBlocks: new Int32Array([0]),
      params: new Int32Array([]),
      ...useTable,
    });
    const runCert = (cert) => ({
      codes: Array.from({ length: cert.order.length }, (_, k) =>
        certFailureWith(cert, REFUSE.top, REFUSE.retSub, REFUSE.callableType, REFUSE.repFits, REFUSE.narrow, k)),
      ok: entry(cert, REFUSE.top, REFUSE.retSub, REFUSE.callableType, REFUSE.repFits, REFUSE.narrow),
    });
    // With confined field.get use (slot 0 = receiver), strict passes
    assert.equal(runCert(makeStackCert(2, {
      useValues: new Int32Array([0]),
      useInsts: new Int32Array([1]),
      useSlots: new Int32Array([0]),
    })).ok, true);
    // Escaping use (slot 1 != receiver) fails structureOk
    assert.equal(runCert(makeStackCert(2, {
      useValues: new Int32Array([0]),
      useInsts: new Int32Array([1]),
      useSlots: new Int32Array([1]),
    })).ok, false);
    // Oversized slot count fails with CERT_STACK
    assert.deepEqual(runCert(makeStackCert(STACK_OBJECT_SLOTS + 1, {
      useValues: new Int32Array([0]),
      useInsts: new Int32Array([1]),
      useSlots: new Int32Array([0]),
    })).codes, [CERT_STACK, CERT_OK]);
  });

  // A stack object may be a direct call argument when the callee summary carries
  // ARG_NO_ESCAPE and ARG_NO_REF_WRITE (useSummary); the callee's own claims (paramSummary) are checked
  // against its body; the frame holds at most STACK_FRAME_WORDS words (headers included).
  it("alloc.stack as a direct call argument: passes only with both summaries; callee summaries are checked against the body; 1 KiB budget per frame", () => {
    const VK_INST = 1;
    const both = ARG_NO_ESCAPE | ARG_NO_REF_WRITE;
    assert.deepEqual([STACK_OBJECT_SLOTS, STACK_OBJECTS_MAX, STACK_FRAME_WORDS], [32, 16, 128]);
    // v0 = alloc.stack; call @2(v0) (no result)
    const caller = (summary) => certOf({
      insts: new Int32Array([OP_ALLOC_STACK, 0, 1, 2, OP_CALL, -1, 2, 0]),
      values: new Int32Array([VK_INST | (REP_REF << 8), 1, 0, 0]),
      blocks: new Int32Array([0, -1, -1, 0, 0, 0]),
      extra: new Int32Array([1, 0]),
      order: new Int32Array([0, 1]), orderBlock: new Int32Array([0, 0]), liveBlocks: new Int32Array([0]), params: new Int32Array([]),
      useValues: new Int32Array([0]), useInsts: new Int32Array([1]), useSlots: new Int32Array([0]),
      ...(summary === undefined ? {} : { useSummary: new Int32Array([summary]) }),
    });
    const ok = (cert) => entry(cert, REFUSE.top, REFUSE.retSub, REFUSE.callableType, REFUSE.repFits, REFUSE.narrow);
    assert.equal(ok(caller(both)), true);
    assert.equal(ok(caller(undefined)), false, "no summary: a call argument escapes");
    assert.equal(ok(caller(ARG_NO_ESCAPE)), false, "the callee may write through it");
    assert.equal(ok(caller(ARG_NO_REF_WRITE)), false, "the callee may let it escape");

    // callee(p): one use of p at row 0 with opcode `op` and ordinal `slot`; p claims `claim`
    const callee = (op, slot, claim, summary = 0) => certOf({
      insts: new Int32Array([op, -1, 0, 0]),
      values: new Int32Array([VK_PARAM | (REP_REF << 8), 1, 0, 0]),
      blocks: new Int32Array([0, -1, -1, 0, 0, 0]),
      extra: new Int32Array([1, 0]),
      order: new Int32Array([0]), orderBlock: new Int32Array([0]), liveBlocks: new Int32Array([0]), params: new Int32Array([0]),
      useValues: new Int32Array([0]), useInsts: new Int32Array([0]), useSlots: new Int32Array([slot]),
      useSummary: new Int32Array([summary]), paramSummary: new Int32Array([claim]),
    });
    assert.equal(paramUseOk(callee(OP_FIELD_GET, 0, both), 0), true, "a read keeps both claims");
    assert.equal(paramUseOk(callee(OP_FIELD_SET, 0, ARG_NO_ESCAPE), 0), true, "a write keeps ARG_NO_ESCAPE");
    assert.equal(paramUseOk(callee(OP_FIELD_SET, 0, both), 0), false, "a write breaks ARG_NO_REF_WRITE");
    assert.equal(paramUseOk(callee(OP_FIELD_SET, 1, ARG_NO_ESCAPE), 0), false, "a stored value escapes");
    assert.equal(paramUseOk(callee(OP_CALL, 0, both, both), 0), true, "passed on to a keeping callee");
    assert.equal(paramUseOk(callee(OP_CALL, 0, both, ARG_NO_ESCAPE), 0), false);
    assert.equal(paramUseOk(callee(OP_CALL, 0, ARG_NO_ESCAPE, ARG_NO_ESCAPE), 0), true);
    assert.equal(paramUseOk(callee(OP_CALL_CLOSURE, 1, ARG_NO_ESCAPE, both), 0), false, "only direct calls");
    assert.equal(paramUseOk(callee(OP_GLOBAL_SET, 1, 0), 0), true, "no claim, no constraint");
    // v1 = field.get p.x; rc.dec v1: a value read out of a ARG_NO_REF_WRITE parameter is never released
    const release = (claim) => certOf({
      insts: new Int32Array([OP_FIELD_GET, 1, 0, 0, OP_RC_DEC, -1, 1, -1]),
      values: new Int32Array([VK_PARAM | (REP_REF << 8), 1, 0, 0, VK_INST | (REP_VALUE << 8), 1, 0, 0]),
      blocks: new Int32Array([0, -1, -1, 0, 0, 0]),
      extra: new Int32Array([1, 0]),
      order: new Int32Array([0, 1]), orderBlock: new Int32Array([0, 0]), liveBlocks: new Int32Array([0]), params: new Int32Array([0]),
      useValues: new Int32Array([0, 1]), useInsts: new Int32Array([0, 1]), useSlots: new Int32Array([0, 0]),
      paramSummary: new Int32Array([claim]),
    });
    assert.equal(paramUseOk(release(both), 1), false);
    assert.equal(paramUseOk(release(ARG_NO_ESCAPE), 1), true);

    // n stack objects of `slots` slots, each only read: the frame budget counts 1 + slots words each
    const frame = (n, slots) => {
      const insts = [], values = [], uses = [];
      for (let k = 0; k < n; k++) {
        insts.push(OP_ALLOC_STACK, 2 * k, 1, slots, OP_FIELD_GET, 2 * k + 1, 2 * k, 0);
        values.push(VK_INST | (REP_REF << 8), 1, 2 * k, 0, VK_INST | (REP_VALUE << 8), 1, 2 * k + 1, 0);
        uses.push(2 * k + 1);
      }
      const rows = Int32Array.from({ length: 2 * n }, (_, k) => k);
      return certOf({
        insts: new Int32Array(insts), values: new Int32Array(values), blocks: new Int32Array([0, -1, -1, 0, 0, 0]),
        extra: new Int32Array([1, 0]), order: rows, orderBlock: new Int32Array(2 * n), liveBlocks: new Int32Array([0]), params: new Int32Array([]),
        useValues: Int32Array.from({ length: n }, (_, k) => 2 * k), useInsts: new Int32Array(uses), useSlots: new Int32Array(n),
      });
    };
    assert.equal(ok(frame(3, STACK_OBJECT_SLOTS)), true, "3 × 33 = 99 words");
    assert.equal(ok(frame(4, STACK_OBJECT_SLOTS)), false, "4 × 33 = 132 words > 128 (1 KiB)");
    assert.equal(ok(frame(STACK_OBJECTS_MAX, 7)), true, "16 × 8 = 128 words");
    assert.equal(ok(frame(STACK_OBJECTS_MAX + 1, 1)), false, "over the object count");
  });
});

describe("mir-cert-verify: certificate at the exit of the dev pipeline (run on every compile) and its cost", () => {
  const DEV_DIR = join(FIXTURES, "..", "dev");
  const names = readdirSync(DEV_DIR).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3)).sort();

  // the time is asserted, not printed. The budget is per instruction (module sizes differ; only the cost per instruction compares),
  // taking the minimum of 10 runs per module (after JIT warm-up; the minimum filters scheduling jitter). Measured (96-core arm64 server, load 70–85, three times):
  // 48 modules, 8102 instructions, 374 ns / instruction, worst module 0.25–0.29 ms. The budget is 2000 ns / instruction (about 5x margin against full-load jitter),
  // still catching an implementation that degrades to quadratic or allocates per instruction (that reaches microseconds); 5 ms per module is a loose version of "one module < 1 ms".
  const BUDGET_NS_PER_INST = 2000;
  const BUDGET_MODULE_MS = 5;
  it("all samples in test/fixtures/dev pass the certificate; certificate time is within budget (per instruction, per module)", async () => {
    let worstModule = 0;
    let worstName = "";
    let total = 0;
    let funcs = 0;
    let instCount = 0;
    for (const name of names) {
      const out = await compileSource(readFileSync(join(DEV_DIR, `${name}.ts`), "utf8"), ({ stdClosure: true }));
      const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
      const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
      const insts = instantiateModuleDev(view, mod);
      const oracles = certOraclesOf(view);
      for (const inst of insts) assert.deepEqual(certifyFunc(mod, inst.func, view.types, oracles, view.certScratch), [], `${name} ${inst.defKey}`);
      let best = Infinity;
      for (let rep = 0; rep < 10; rep++) {
        // Measure process CPU time (user + system) rather than wall clock so OS preemption on a
        // shared build host never triggers a false timeout while keeping the exact per-inst budget.
        const u0 = process.cpuUsage();
        for (const inst of insts) certifyFunc(mod, inst.func, view.types, oracles, view.certScratch);
        const { user, system } = process.cpuUsage(u0);
        best = Math.min(best, (user + system) / 1000);
      }
      total += best;
      funcs += insts.length;
      instCount += insts.reduce((n, inst) => n + inst.func.body.instCount, 0);
      if (best > worstModule) { worstModule = best; worstName = name; }
    }
    const nsPerInst = (total * 1e6) / instCount;
    console.log(`mir-cert: ${names.length} modules, ${funcs} functions, ${instCount} instructions, total ${total.toFixed(3)} ms ` +
      `(${nsPerInst.toFixed(1)} ns / instruction), worst module ${worstName} ${worstModule.toFixed(3)} ms`);
    assert.ok(instCount > 1000, `the fixtures must exercise the certificate (${instCount} instructions)`);
    assert.ok(nsPerInst < BUDGET_NS_PER_INST, `certificate ${nsPerInst.toFixed(1)} ns / instruction exceeds ${BUDGET_NS_PER_INST}`);
    assert.ok(worstModule < BUDGET_MODULE_MS, `certificate ${worstModule.toFixed(3)} ms on ${worstName} exceeds ${BUDGET_MODULE_MS} ms`);
  });
});
