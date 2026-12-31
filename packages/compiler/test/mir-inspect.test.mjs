import { it } from "node:test";
import assert from "node:assert/strict";
import * as ops from "../src/mir/ir/ops.ts";
import { birthQuietAt } from "../src/mir/verification/mir-cert-verify.gen.ts";
import { compileSource } from "./support/front-end.mjs";
import { emitReplacementUnit } from "../src/emit/runtime/m5-program-units.ts";
import { openLlvm } from "../../host-node/src/libllvm.mjs";
import { checkoutAbi, checkoutRtBindings } from "./support/rt-table.mjs";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { certifyFunc, certOraclesOf, verifyFunc, STAGE_INSTANCE } from "../src/mir/verification/verify.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { MirBody, MirModule, FK_NORMAL } from "../src/mir/ir/body.ts";
import { MirBuilder } from "../src/mir/ir/build.ts";
import { peepholeDrc } from "../src/mir/legalization/m4-peephole-drc.ts";

it("inspect polls are observable calls and never quiet in a DRC birth window", () => {
  assert.equal(typeof ops.OP_DBG_SAFEPOINT, "number");
  const info = ops.opInfo(ops.OP_DBG_SAFEPOINT);
  assert.ok(info.effect & ops.EFF_OBSERVE);
  assert.ok(info.effect & ops.EFF_CALL);
  assert.equal(birthQuietAt({ insts: Int32Array.of(info.op, -1, -1, -1) }, 0), false);
});

it("a poll severs Birth pairing and rejects uninitialized or scalar shadow slots", () => {
  const types = { getType: () => undefined };
  const module = new MirModule("demo:main.ts", types);
  const body = new MirBody();
  const b = new MirBuilder(body, ops.MTY_UNDEFINED);
  b.newEntryBlock();
  const defKey = "demo:main.ts#f";
  const func = { defIdx: module.internDef(defKey), kind: FK_NORMAL, params: [], hasSelf: false, env: -1,
    localSlots: [], declType: 0, retType: ops.MTY_VOID, body };
  const obj = b.emit(ops.OP_CLASS_NEW, 1, module.internDef("demo:main.ts#Box"), ops.BIRTH_REGISTER_ZCT);
  body.setValueRep(obj, ops.REP_REF);
  const offset = body.allocExtra([1, obj]);
  body.debugScopes = new Map([[0, { parent: undefined, bindings: new Set() }]]);
  b.emit(ops.OP_DBG_SAFEPOINT, 0, 0, offset);
  b.emit(ops.OP_RC_INC, 0, obj, 0);
  const scalar = b.emit(ops.OP_CONST_NUM, ops.MTY_NUMBER, 0, 0);
  body.setValueRep(scalar, ops.REP_F64);
  b.ret(-1);
  const errors = () => certifyFunc(module, func, types);
  assert.equal(peepholeDrc({ module, func, defKey }), 0);
  assert.deepEqual(errors(), []);
  body.setB(body.valueDef(obj), ops.BIRTH_SKIP_ZCT);
  assert.match(errors().join(), /Birth 1/);
  body.setB(body.valueDef(obj), ops.BIRTH_REGISTER_ZCT);
  body.extra.set(offset + 1, scalar);
  assert.match(errors().join(), /dbg.safepoint/);
  assert.match(verifyFunc(module, func, STAGE_INSTANCE).join(), /used before its definition/);
  const uninitialized = body.newValue(ops.VK_INST, 1, -1);
  body.setValueRep(uninitialized, ops.REP_REF);
  body.extra.set(offset + 1, uninitialized);
  assert.match(errors().join(), /dbg.safepoint/);
});

it("only inspect images emit certified calls, with balanced return, unwind and suspend exits", async () => {
  const source = [
    "function probe(xs: number[], n: number) {",
    "  while (n > 0) { n--; }",
    "  const alias = xs;",
    "  if (n < 0) throw new Error('negative');",
    "  return alias[0];",
    "}",
    "async function task(xs: number[]) {",
    "  try { await Promise.resolve(1); return probe(xs, 1); }",
    "  catch { return xs[0]; }",
    "}",
    "console.log(task([5]));",
  ].join("\n");
  const fe = await compileSource(source, { stdClosure: true });
  const manifest = { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, hot: true, lineTables: true };
  const plain = emitDevUnits(fe, manifest);
  // Neither `lith watch` nor a release has an instruction of it.
  const release = emitDevUnits(fe, { ...manifest, hot: false }, releaseLowering());
  for (const u of [...plain, ...release]) assert.doesNotMatch(u.llText, /lith_inspect|%dbg\./);
  let patch;
  const lower = (view, modules) => {
    const out = lowerProgramDev(view, modules);
    const app = out.find(m => m.mir1.moduleKey === "demo:main.ts");
    const probe = app.instances.find(i => i.defKey === "demo:main.ts#probe");
    patch = emitReplacementUnit(view, [probe], 17, checkoutRtBindings()).llText;
    const { body } = probe.func;
    assert.deepEqual(certifyFunc(probe.module, probe.func, view.types, certOraclesOf(view)), []);
    const polls = body.blockOrder().flatMap(b => body.instsOf(b)).filter(i => body.op(i) === ops.OP_DBG_SAFEPOINT);
    assert.ok(polls.length >= 5);
    const first = body.a(polls[0]);
    const last = body.a(polls.at(-1));
    const scope = body.debugScopes.get(first);
    assert.equal(body.debugScopes.get(last), scope);
    assert.ok([...scope.bindings].some(id => !body.debugLocations.get(first).has(id) && body.debugLocations.get(last).has(id)));
    assert.ok(scope.parent.bindings.size >= 2);
    assert.ok(polls.some(i => body.listOperands(i).includes(probe.func.params[0])));
    assert.ok(app.instances.some(i => i.func.coroStep && i.func.body.blockOrder().some(b =>
      i.func.body.instsOf(b).some(k => i.func.body.op(k) === ops.OP_DBG_SAFEPOINT))));
    return out;
  };
  const units = emitDevUnits(fe, { ...manifest, inspect: true }, lower, undefined, false);
  const ll = units.find(u => u.name === sym.moduleUnit("demo:main.ts")).llText;
  const root = units.find(u => u.name === "prog_root").llText;
  for (const symbol of ["thread", "enter", "suspend", "poll", "console", "exception"]) assert.ok(root.includes(`c"lith_inspect_${symbol}"`));
  assert.match(patch, /@"lith_inspect\.[^\n]* = private unnamed_addr constant [^\n]*, i32 17, i32 \d+, i32 1, i32 2, i32 0 \}/);
  const llvm = openLlvm();
  try {
    for (const ir of [ll, patch]) {
      const mod = llvm.parse(Buffer.from(ir), "instrumented.ll");
      try { mod.verify(); } finally { mod.dispose(); }
    }
  } finally { llvm.close(); }
  assert.match(ll, /exc:\n  call void @"lith_inspect_exception"\(ptr %iso, i32 1\)\n  store ptr %dbg\.previous, ptr %dbg\.top, align 8\n  ret /);
  assert.match(ll, /lp\d+:\n  call void @"lith_inspect_exception"\(ptr %iso, i32 0\)\n  %ex\d+ = call i64 @lithrt_isolate_exception/);
  assert.match(ll, /call void @"lith_inspect_poll"\(ptr %iso, i32 \d+, ptr [^,]+, i32 \d+\)/);
  assert.ok(units.some(u => u.llText.includes('call void @"lith_inspect_console"')));
  let linked = 0;
  for (const fn of ll.split("\ndefine ").slice(1)) {
    const body = fn.slice(0, fn.indexOf("\n}"));
    const link = "store ptr %dbg.frame, ptr %dbg.top,", unlink = "store ptr %dbg.previous, ptr %dbg.top,";
    if (!body.includes(link)) continue;
    linked++;
    assert.equal(body.split(link).length, 2);
    // The host can return a terminal sentinel before the record is linked.
    // Each return has its own unlinking right in front of it, so that none can stand for another.
    const before = body.slice(0, body.indexOf(link));
    assert.match(before, /br i1 %stk\.low, label %stk\.trap, label %(bb\d+)\nstk\.trap:\n  call void @"?lith_cg_stack_exhausted"?\(\)\n  ret [^\n]+\n\1:/);
    assert.ok(!before.includes(unlink));
    for (const block of body.split(/\n(?=[^ \n]+:\n)/)) {
      const returns = block.match(/^  ret /gm)?.length ?? 0;
      const unlinked = block.match(/^  store ptr %dbg\.previous, ptr %dbg\.top, align 8(?:, !dbg !\d+)?\n(?:  %\w+ = [^\n]+\n)*  ret /gm)?.length ?? 0;
      assert.equal(unlinked, block.startsWith("stk.trap:") ? 0 : returns, block);
      assert.equal(block.split(unlink).length - 1, unlinked, block);
    }
  }
  assert.ok(linked >= 4, linked + " functions with a record");
});

it("a split moves the suspend exit in just the specialized instance", () => {
  const source = new MirBody();
  const b = new MirBuilder(source, ops.MTY_UNDEFINED);
  b.newEntryBlock();
  b.emit(ops.OP_CONST_NUM, ops.MTY_NUMBER, 0, 0);
  b.ret(-1);
  const resume = source.newBlockIn(-1);
  source.debugSuspends = new Map([[0, resume]]);
  const body = source.clone();
  const tail = body.splitAfter(0);
  assert.deepEqual([...body.debugSuspends], [[tail, resume]]);
  assert.deepEqual([...source.debugSuspends], [[0, resume]]);
});


it("optimized inspect keeps inline names, TDZ and coroutine exits", async () => {
  const fe = await compileSource(`class Scale {
    twice(input: number): number {
      const scaled = input * 2;
      return scaled;
    }
  }
  async function compute(seed: number) {
    const factor = new Scale();
    const before = factor.twice(seed);
    const after = await Promise.resolve(before);
    console.log(seed, before, after);
  }
  compute(21);`, { stdClosure: true });
  const manifest = { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, hot: true, lineTables: true, inspect: true };
  let result;
  emitDevUnits(fe, manifest, releaseLowering({}, r => result = r), undefined, false);
  const app = result.modules.find(m => m.mir1.moduleKey === "demo:main.ts");
  const { body } = app.instances.find(i => i.func.coroStep).func;
  const blocks = body.blockOrder();
  const sites = blocks.flatMap(b => body.instsOf(b)).filter(i => body.op(i) === ops.OP_DBG_SAFEPOINT).map(i => body.a(i));
  assert.equal(new Set(sites).size, sites.length);
  const names = sites.map(site => [...body.debugScopes.get(site).bindings].map(id =>
    (body.debugLocations.get(site).has(id) ? "+" : "-") + body.debugOrigins.get(id).name));
  assert.ok(names.some(row => row.includes("-scaled")), JSON.stringify(names));
  assert.ok(names.some(row => row.includes("+scaled")));
  assert.ok(names.some(row => row.includes("+after")));
  assert.equal(body.debugSuspends.size, 1);
  for (const [exit, resume] of body.debugSuspends) {
    assert.ok(blocks.includes(exit) && blocks.includes(resume));
    assert.equal(body.termOp(exit), ops.T_RETURN);
  }
});

it("optimized constructor polls exclude live stack owners and the generated certificate rejects injected owners", async () => {
  const { certBody, certPredicates } = await import("../src/mir/verification/verify.ts");
  const { certFailureWith, CERT_REP, CERT_OK } = await import("../src/mir/verification/mir-cert-verify.gen.ts");
  const fe = await compileSource(`class Pair {
    x: number; y: number;
    constructor(x: number, y: number) { this.x = x; this.y = y; }
  }
  class Sub extends Pair {}
  export function read(n: number) { return new Pair(n, 2).y; }
  console.log(read(1), new Sub(1, 2).y);`, { stdClosure: true });
  let result, program;
  const lower = releaseLowering({}, r => result = r);
  emitDevUnits(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, hot: true, lineTables: true, inspect: true },
    (view, ...args) => { program = view; return lower(view, ...args); }, undefined, false);
  const instance = result.modules.find(m => m.mir1.moduleKey === "demo:main.ts").instances.find(i => i.defKey === "demo:main.ts#read");
  const { func, module } = instance;
  const body = func.body;
  const cert = certBody(func);
  const alloc = cert.order.findIndex(i => body.op(i) === ops.OP_ALLOC_STACK);
  assert.ok(alloc >= 0);
  const obj = body.result(cert.order[alloc]);
  const poll = cert.order.findIndex((i, k) => k > alloc && body.op(i) === ops.OP_DBG_SAFEPOINT);
  assert.ok(poll > alloc && cert.order.slice(poll + 1).some(i => body.valueOperands(i).includes(obj)));
  const i = cert.order[poll];
  assert.ok(!body.listOperands(i).includes(obj));
  const { top, retSub, callableType, repFits, narrow } = certPredicates(module, func, program.types, certOraclesOf(program));
  const verdict = () => certFailureWith(certBody(func), top, retSub, callableType, repFits, narrow, poll);
  assert.equal(verdict(), CERT_OK);
  body.setB(i, body.allocExtra([1, obj]));
  assert.equal(verdict(), CERT_REP);
  body.setB(i, body.allocExtra([1, body.newValue(ops.VK_INST, ops.MTY_NUMBER, -1)]));
  assert.equal(verdict(), CERT_REP);
});

it("switch entries and early captures carry certified path witnesses in dev and optimized images", async () => {
  const fe = await compileSource(`function choose(n: number) {
    switch(n) {
      case 0: const earlier = 73; console.log(earlier);
      case 1: console.log(n);
    }
  }
  function outer() {
    function peek() { return later; }
    try { peek(); } catch {}
    let later = 17;
    console.log(peek());
  }
  choose(1); choose(0); outer();`, { stdClosure: true });
  for (const lower of [lowerProgramDev, releaseLowering()]) {
    const units = emitDevUnits(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, hot: true, lineTables: true, inspect: true }, lower, undefined, false);
    const ll = units.find(u => u.name === sym.moduleUnit("demo:main.ts")).llText;
    assert.match(ll, /\?\d+:earlier/);
    assert.match(ll, /\?\d+:later/);
    const llvm = openLlvm();
    try {
      const mod = llvm.parse(Buffer.from(ll), "paths.ll");
      try { mod.verify(); } finally { mod.dispose(); }
    } finally { llvm.close(); }
  }
});

it("only a surviving scalar stack home can accept writes, including when two names share a value", async () => {
  const fe = await compileSource(`function update(n: number) {
    const big = 123456789012345678901234567890n;
    let x = n;
    try { x = n + 1; } catch { x++; }
    const copy = x;
    console.log(x, big, copy);
  }
  update(4);`, { stdClosure: true });
  const { debugRows } = await import("../src/emit/functions/m5-function.ts");
  const { DebugInfo } = await import("../src/emit/debug/m5-debug.ts");
  let rows;
  const units = emitDevUnits(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, hot: true, lineTables: true, inspect: true },
    (view, ...args) => {
      const modules = lowerProgramDev(view, ...args);
      const update = modules.flatMap(m => m.instances).find(i => i.defKey === "demo:main.ts#update");
      rows = debugRows(update.func.body, new DebugInfo("demo:main.ts", update.module.lineStarts), "demo:main.ts");
      return modules;
    }, undefined, false);
  const last = rows.split("\n").find(row => row.includes("+const:copy"));
  assert.ok(last, rows);
  assert.ok(last.includes("%f64:x") && last.includes("+ssa:n") && last.includes("+const:big"), last);
  const ll = units.find(u => u.name === sym.moduleUnit("demo:main.ts")).llText;
  assert.match(ll, /dbg\.write\.\d+:[^]*store double .*ptr %ls\d+/);
});
