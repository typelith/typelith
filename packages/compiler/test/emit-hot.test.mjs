import { programViewOf } from "../src/mir/ir/program-view.ts";
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { checkoutAbi, checkoutRtBindings } from './support/rt-table.mjs';
import { CodeGen } from '../src/emit/functions/m5-codegen.ts';
import { FuncEmitter } from '../src/emit/functions/m5-function.ts';
import { emitReplacementUnit } from '../src/emit/runtime/m5-program-units.ts';
import { HOT_ABORTED_IMAGE, HOT_ABORTED_INIT, HOT_ABORTED_TYPES, VAL_HOLE } from '../src/emit/ir/m5-abi.gen.ts';
import { NUM_GOFF, NUM_GOFF_TDZ, UnitBuilder } from '../src/emit/ir/m5-unit.ts';
import { sym, llGlobal } from '../src/emit/ir/m5-mangle.ts';
import { MirBody, MirModule, FK_NORMAL, FK_INIT } from '../src/mir/ir/body.ts';
import { T_UNREACHABLE } from '../src/mir/ir/ops.ts';
import { TY_FUNC, TY_NUMBER, TY_VOID } from '../src/hir/types/types.ts';
import { DECL_FUNC } from '../src/hir/tree/segment.ts';
import { openLlvm } from '../../host-node/src/libllvm.mjs';
import { compileSource } from './support/front-end.mjs';
import { offeredSymbols } from './support/hot-image.mjs';
import { devEmitContext, emitDevUnits } from '../src/driver/pipeline.ts';
import { lowerModuleMir1, instantiateModuleDev } from '../src/mir/pipeline/dev-pipeline.ts';
import { releaseLowering } from '../src/mir/pipeline/release-pipeline.ts';

function emit(dev, { kind = FK_NORMAL, coroStep = false, env = -1, voidResult = false, hotEpoch = 0, patch = false, initFirst = false } = {}) {
  const types = {
    getType: (id) => id === 1
      ? { tag: TY_FUNC, signatures: [{ params: Array.from({ length: 10 }, () => ({ type: 2 })), returnType: 3, thisType: 0 }] }
      : { tag: id === 3 && voidResult ? TY_VOID : TY_NUMBER },
  };
  const view = { types, decl: () => ({ type: 1, kind: DECL_FUNC, flags: 0 }), canonical: (d) => d, makesErrors: () => false };
  const module = new MirModule('test', types);
  const body = new MirBody();
  body.setTerm(body.newBlockIn(-1), T_UNREACHABLE, -1, -1, -1);
  const func = { body, kind, coroStep, env, params: kind === FK_INIT ? [] : coroStep ? [0, 1, 2] : Array.from({ length: 10 }, (_, i) => i), localSlots: [], retType: 3 };
  const unit = new UnitBuilder('test');
  const instance = { defKey: 'test#f', module, func };
  if (patch) return emitReplacementUnit(view, [instance, ...(initFirst ? [{ ...instance, defKey: 'new#<module_init>', func: { ...func, kind: FK_INIT, params: [] } }] : [])], hotEpoch, checkoutRtBindings()).llText;
  new FuncEmitter(unit, view, instance).emit(dev, hotEpoch);
  return unit.finish('').llText;
}

test('dev trampoline preserves many-argument and void signatures; release/init/resume stay direct', () => {
  const llvm = openLlvm();
  const machine = llvm.targetMachine({ triple: llvm.hostTriple(), cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 1 });
  try {
    for (const options of [{}, { env: 99 }, { voidResult: true }]) {
      const ir = emit(true, options);
      assert.equal(ir, emit(true, options));
      assert.ok(ir.includes(`${llGlobal(sym.fslot('test#f'))} = hidden global ptr ${llGlobal(sym.fnImpl('test#f', 0))}`));
      assert.match(ir, /musttail call/);
      assert.ok(ir.includes(`!associated !{ptr ${llGlobal(sym.fnImpl('test#f', 0))}}`));
      const module = llvm.parse(Buffer.from(ir), 'trampoline.ll');
      try { module.setTarget(machine); module.verify(); module.runPasses('default<O1>', machine); assert.ok(module.emitObject(machine).length > 0); } finally { module.dispose(); }
    }
    for (const ir of [emit(false), emit(true, { kind: FK_INIT }), emit(true, { coroStep: true, env: 99 })]) {
      assert.doesNotMatch(ir, /lith_fslot|\$v0|musttail/);
      const module = llvm.parse(Buffer.from(ir), 'direct.ll');
      try { module.setTarget(machine); module.verify(); module.runPasses('default<O1>', machine); assert.ok(module.emitObject(machine).length > 0); } finally { module.dispose(); }
    }
  } finally { machine.dispose(); llvm.close(); }
});

test('hot epochs emit only replacement bodies and reject nonreplaceable entries', () => {
  const llvm = openLlvm();
  const machine = llvm.targetMachine({ triple: llvm.hostTriple(), cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 1 });
  try {
    for (const hotEpoch of [1, 2, 21]) {
      const ir = emit(true, { hotEpoch });
      assert.ok(ir.includes(llGlobal(sym.fnImpl('test#f', hotEpoch))));
      assert.doesNotMatch(ir, /lith_fslot|musttail|\$v0/);
      const module = llvm.parse(Buffer.from(ir), 'replacement.ll');
      try { module.setTarget(machine); module.verify(); module.runPasses('default<O1>', machine); assert.ok(module.emitObject(machine).length > 0); }
      finally { module.dispose(); }
    }
    for (const hotEpoch of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => emit(true, { hotEpoch }), /invalid hot epoch/);
    assert.throws(() => emit(false, { hotEpoch: 1 }), /invalid hot epoch/);
    assert.throws(() => emit(true, { hotEpoch: 1, kind: FK_INIT }), /replaceable function/);
    assert.throws(() => emit(true, { hotEpoch: 1, coroStep: true }), /replaceable function/);
  } finally { machine.dispose(); llvm.close(); }
});

test('epoch zero object fingerprint', () => {
  const llvm = openLlvm();
  const machine = llvm.targetMachine({ triple: llvm.hostTriple(), cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 1 });
  const module = llvm.parse(Buffer.from(emit(true)), 'epoch-zero.ll');
  try {
    module.setTarget(machine); module.verify(); module.runPasses('default<O1>', machine);
    console.log('epoch-zero.o sha256=' + createHash('sha256').update(module.emitObject(machine)).digest('hex'));
  } finally { module.dispose(); machine.dispose(); llvm.close(); }
});

test('only an archive declaring hot enables the dev host table; release strips it', async () => {
  const fe = await compileSource(`
    class Cat {}
    function make(C: typeof Cat): Cat { return new C(); }
    function construct(): Cat { return make(Cat); }
    export function answer(): number { return 42; }
    console.log(answer(), new Cat().constructor.name);
  `, { stdClosure: true });
  const manifest = { layoutHash: 1n, layoutSymbol: 'lith_layout_v1', abi: checkoutAbi };
  const llvm = openLlvm();
  try {
    for (const hot of [false, true]) {
      const units = emitDevUnits(fe, { ...manifest, hot });
      const root = units.find(u => u.name === 'prog_root');
      assert.equal(root.llText.includes('@lith_hot_table ='), hot);
      assert.equal(root.llText.includes('call void @lithrt_set_idle_hook'), hot);
      // Without the archive's hot capability no unit has a replaceable slot or a musttail trampoline
      if (!hot) assert.doesNotMatch(units.map(u => u.llText).join('\n'), /lith_fslot|musttail|\$v0/);
      else assert.match(units.filter(u => !u.root).map(u => u.llText).join('\n'), /musttail call/);
      if (hot) {
        assert.match(root.llText, /lith_fslot/);
        assert.doesNotMatch(root.llText, /lith_cg_shared_(?:load|store)/);
        assert.doesNotMatch(units.find(u => u.name === 'lith_support').llText, /lith_cg_shared_(?:load|store)/);
        const rootAll = units.filter((u) => u.root).map((u) => u.llText).join('\n');
        assert.match(rootAll, /lithrt_gc_release/);
        assert.match(rootAll, /c"lithrt_types_register"/);
        assert.match(rootAll, /c"lithrt_image_register"/);
        assert.ok(units.filter(u => !u.root).some(u => u.symbols.definedFunctions.some(name => rootAll.includes(`c"${name}"`))), "host function addresses share the runtime table");
        const names = offeredSymbols(root);
        assert.ok(names.length > 100);
        assert.ok(names.some(n => n.startsWith("lithfn_")), "publish the callable trampoline for cross-module replacements");
        assert.deepEqual(names, [...new Set(names)].sort());
        // Only the dormant construct() uses Cat as a value. Bringing it into the patch needs a real factory.
        const ctx = devEmitContext(fe, { ...manifest, hot });
        const mir = lowerModuleMir1(fe.hirModules.get('demo:main.ts'), ctx.view);
        const changed = instantiateModuleDev(ctx.view, mir).filter(i => i.func.kind === FK_NORMAL && !names.includes(sym.fn(i.defKey)));
        const patch = emitReplacementUnit(ctx.view, changed, 1, ctx.rt, ctx.native, new Set(changed.map(i => i.defKey)), s => names.includes(s));
        assert.deepEqual(patch.classIssue, { code: 'constructor_read', symbol: 'demo:main.ts#Cat' });
        assert.equal(root.llText, emitDevUnits(fe, { ...manifest, hot }).find(u => u.name === 'prog_root').llText);
      }
      for (const part of units.filter((u) => u.root)) {
        const mod = llvm.parse(Buffer.from(part.llText), `${part.name}.ll`);
        try { mod.verify(); } finally { mod.dispose(); }
      }
    }
    // A program that no watch started takes no patch: the same modules, a root without the table
    const [open, fixed] = [false, true].map(fixedProgram => emitDevUnits(fe, { ...manifest, hot: true, fixedProgram }));
    assert.doesNotMatch(fixed.map(u => u.llText).join("\n"), /lith_hot_(?:table|symbols|name)|lithrt_set_idle_hook/);
    assert.deepEqual(fixed.filter(u => !u.root).map(u => u.name), open.filter(u => !u.root).map(u => u.name));
    const defined = new Set(fixed.flatMap(u => u.symbols.definedFunctions));
    for (const name of ["lith_cg_call_value", "lith_cg_set_property", "lith_cg_layout_error"]) assert.ok(defined.has(name), `modules call ${name}`);
    const release = emitDevUnits(fe, { ...manifest, hot: true }, releaseLowering());
    assert.doesNotMatch(release.map(u => u.llText).join('\n'), /lith_hot|lith_fslot|lithrt_set_idle_hook|\$v0/);
  } finally { llvm.close(); }
});

test('a replacement introducing unaligned DataView accesses owns its bytewise helpers', async () => {
  const fe = await compileSource(`
    const view = new DataView(new SharedArrayBuffer(16));
    view.setBigUint64(1, 2n);
    console.log(view.getBigUint64(1));
  `, { stdClosure: true });
  const ctx = devEmitContext(fe, { layoutHash: 1n, layoutSymbol: 'lith_layout_v1', hot: true, abi: checkoutAbi });
  const mir = lowerModuleMir1(fe.hirModules.get('std:src/collections/dataview.ts'), ctx.view);
  const changed = instantiateModuleDev(ctx.view, mir).filter(i => ['word', 'storeBig64'].includes(ctx.view.fnInfo(i.defKey)?.name));
  assert.equal(changed.length, 2);
  const patch = emitReplacementUnit(ctx.view, changed, 1, ctx.rt, ctx.native, new Set(), s => s !== 'lith_cg_shared_load' && s !== 'lith_cg_shared_store');
  assert.deepEqual(patch.unresolved, []);
  assert.doesNotMatch(patch.symbols.definedFunctions.join(' '), /lith_cg_shared_/);
  assert.match(patch.llText, /define private i64 @"lith_cg_shared_load"/);
  assert.match(patch.llText, /define private void @"lith_cg_shared_store"/);
  assert.match(patch.llText, /load atomic i8, ptr %at unordered, align 1/);
  assert.match(patch.llText, /store atomic i8 %b, ptr %at unordered, align 1/);
});

test('replacement reads a module global through its defining image descriptor', async () => {
  const { lowerProgramDev } = await import('../src/mir/pipeline/dev-pipeline.ts');
  const fe = await compileSource('let count = 1; export function read() { return ++count; }', { stdClosure: true });
  const { view } = devEmitContext(fe, { layoutHash: 1n, layoutSymbol: 'lith_layout_v1' });
  const funcs = lowerProgramDev(view, fe.hirModules).flatMap(m => m.instances).filter(i => view.fnInfo(i.defKey)?.name === 'read');
  assert.equal(funcs.length, 1);
  const ir = emitReplacementUnit(view, funcs, 1, checkoutRtBindings()).llText;
  assert.match(ir, /@"lith_goff\.[^"]+" = external constant \{ i32, i32 \}/);
  assert.match(ir, /getelementptr inbounds ptr/);
});

test('selected M1 lowering emits only the requested function, including a separate initializer selection', async () => {
  const { initDefKey } = await import('../src/emit/runtime/m5-program-units.ts');
  const fe = await compileSource('export function stable() { return 3; } export function edit() { return 4; } console.log(stable() + edit());', { stdClosure: true });
  const seg = fe.hirModules.get(fe.program.entryModules[0]);
  const full = lowerModuleMir1(seg, programViewOf(fe.program));
  const defs = full.funcs.map(fn => full.def(fn.defIdx));
  const edit = defs.find(def => def.endsWith('#edit'));
  assert.ok(edit);
  for (const def of [edit, initDefKey(seg.moduleKey)]) {
    const partial = lowerModuleMir1(seg, programViewOf(fe.program), new Set([def]));
    assert.deepEqual(partial.funcs.map(fn => partial.def(fn.defIdx)), [def]);
  }
});

test('emitReplacementUnit: publish stores before <module_init> before fire_hot_reload, C24 take+release on abort, uses definedFunctions', async () => {
  const fe = await compileSource(`
    let seed = 7;
    export function updated(): number { return ({ tag: seed + 1 }).tag; }
    console.log(updated());
  `, { stdClosure: true });
  const manifest = { layoutHash: 1n, layoutSymbol: 'lith_layout_v1', hot: true, abi: checkoutAbi };
  const ctx = devEmitContext(fe, manifest);
  const seg = fe.hirModules.get('demo:main.ts');
  const mir = lowerModuleMir1(seg, programViewOf(fe.program));
  const instances = instantiateModuleDev(ctx.view, mir);
  const fnInst = instances.find(i => i.defKey.endsWith('#updated'));
  const initInst = instances.find(i => i.func.kind === FK_INIT);
  assert.ok(fnInst && initInst);

  // Pretend neither shapes nor globals nor the new module init are known in the running image yet.
  const unit = emitReplacementUnit(ctx.view, [fnInst, initInst], 1, ctx.rt, ctx.native, new Set(), () => false);
  // Uses definedFunctions (never dropped symbols.functions).
  assert.equal(unit.symbols.functions, undefined);
  assert.ok(unit.symbols.definedFunctions.includes('lith_patch_apply$v1'));
  assert.ok(unit.symbols.definedFunctions.includes(sym.fnImpl(fnInst.defKey, 1)));
  assert.ok(unit.symbols.definedFunctions.includes(sym.fn(initInst.defKey)));

  const applyIdx = unit.llText.indexOf('define i32 @"lith_patch_apply$v1"');
  assert.ok(applyIdx >= 0);
  const applyBody = unit.llText.slice(applyIdx);

  // Registration refusal guards.
  assert.match(applyBody, new RegExp(`lithrt_types_register[\\s\\S]*icmp ne i32 %typebase, 0[\\s\\S]*abort\\.${HOT_ABORTED_TYPES}`));
  assert.match(applyBody, new RegExp(`lithrt_image_register[\\s\\S]*icmp sge i32 %image, 0[\\s\\S]*abort\\.${HOT_ABORTED_IMAGE}`));
  // the plan restarts a program with Worker entries when a patch registers a globals image (driver/watch/watch.ts).
  assert.equal(unit.registersImage, true);
  assert.equal(emitReplacementUnit(ctx.view, [fnInst], 2, ctx.rt, ctx.native, new Set(), () => true).registersImage, false);

  // Commit order MUST be patchData -> store (@lith_fslot.*) -> <module_init> -> lithrt_fire_hot_reload.
  const storePos = applyBody.indexOf(`store ptr ${llGlobal(sym.fnImpl(fnInst.defKey, 1))}, ptr ${llGlobal(sym.fslot(fnInst.defKey))}`);
  const initPos = applyBody.indexOf(`call i1 ${llGlobal(sym.fn(initInst.defKey))}(ptr %iso)`);
  const firePos = applyBody.indexOf('call void @lithrt_fire_hot_reload(ptr %iso)');
  assert.ok(storePos > 0, 'missing @lith_fslot store');
  assert.ok(initPos > 0, 'missing <module_init> call');
  assert.ok(firePos > 0, 'missing lithrt_fire_hot_reload call');
  assert.ok(storePos < initPos, `publish store (${storePos}) must precede <module_init> (${initPos})`);
  assert.ok(initPos < firePos, `<module_init> (${initPos}) must precede lithrt_fire_hot_reload (${firePos})`);

  // Abort.4 retains the borrowed pending exception before clearing the slot (the clear
  // releases the slot's 1-count), reports the value it owns, clears anything the report left pending, then releases
  // its own count exactly once.
  const abort4 = applyBody.slice(applyBody.indexOf(`abort.${HOT_ABORTED_INIT}:`));
  const slot = llGlobal(sym.fslot(fnInst.defKey));
  const saved = applyBody.slice(0, storePos).split('\n').find(line => line.includes(' = load ptr, ptr ' + slot));
  assert.ok(saved, 'H2 must save the live pointer before publishing');
  assert.ok(abort4.slice(0, abort4.indexOf('call ')).includes('store ptr ' + saved.trim().split(' ')[0] + ', ptr ' + slot));
  const calls = [...abort4.matchAll(/call \w+ @"?(\w+)"?\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`);
  assert.deepEqual(calls, [
    'lithrt_isolate_exception(ptr %iso)',
    'lithrt_gc_retain(i64 %pending.exc)',
    `lithrt_isolate_set_exception(ptr %iso, i64 ${VAL_HOLE})`,
    'lithprog_report(ptr %iso, i64 %pending.exc)',
    `lithrt_isolate_set_exception(ptr %iso, i64 ${VAL_HOLE})`,
    'lithrt_gc_release(ptr %iso, i64 %pending.exc)',
  ], `retain+clear+report+clear+release sequence broken in abort.4:\n${abort4}`);
  assert.ok(abort4.includes(`ret i32 ${HOT_ABORTED_INIT}`));

  // Must parse, verify, and emit object code via LLVM 23.
  const llvm = openLlvm();
  const machine = llvm.targetMachine({ triple: llvm.hostTriple(), cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 1 });
  try {
    const mod = llvm.parse(Buffer.from(unit.llText), 'patch$v1.ll');
    try {
      mod.setTarget(machine);
      mod.verify();
      mod.runPasses('default<O1>', machine);
      assert.ok(mod.emitObject(machine).length > 0);
    } finally { mod.dispose(); }
  } finally { machine.dispose(); llvm.close(); }
});

test('dev globals and TDZ use { i32, i32 } image descriptors; release retains scalar i32 offsets', () => {
  const devUnit = new UnitBuilder('dev-mod', undefined, { dev: true });
  const devCg = new CodeGen(devUnit);
  for (const key of ['host#global', 'patch#global']) {
    devCg.imageSlot(devUnit.useNumber(NUM_GOFF, key, '', sym.goff(key)));
    devCg.imageSlot(devUnit.useNumber(NUM_GOFF_TDZ, key, '', sym.goffTdz(key)));
  }
  const devIr = devUnit.finish('').llText + devCg.lines.join('\n');
  assert.equal((devIr.match(/external hidden constant \{ i32, i32 \}/g) ?? []).length, 4);
  assert.equal((devIr.match(/getelementptr inbounds ptr/g) ?? []).length, 4);
  assert.doesNotMatch(devIr, /%gbase|call /);
  assert.deepEqual(
    devUnit.numberReferences().map(r => r.defKey),
    ['host#global', 'host#global', 'patch#global', 'patch#global'],
  );

  const relUnit = new UnitBuilder('release-mod');
  const relCg = new CodeGen(relUnit);
  relUnit.useNumber(NUM_GOFF, 'host#global', '', sym.goff('host#global'));
  assert.equal(relCg.globalsBase(), '%gbase');
  assert.deepEqual(relCg.prologueText(), ['  %gbase = load ptr, ptr %iso, align 8']);
  assert.match(relUnit.finish('').llText, /external hidden constant i32/);
});

test('H3 guards each heap field op once and leaves alloc.stack and release untouched', async () => {
  const fe = await compileSource(`
    class A { x: number; constructor(n: number) { this.x = n; } }
    export function heap(a: A) { a.x = 4; return a.x; }
    export function local(n: number) {
      let sum = 0;
      for (let i = 0; i < n; i++) { const a = new A(i); sum += a.x; }
      return sum;
    }
    console.log(heap(new A(1)), local(5));`, { stdClosure: true });
  const manifest = { layoutHash: 1n, layoutSymbol: 'lith_layout_v1', abi: checkoutAbi };
  const { view } = devEmitContext(fe, { ...manifest, hot: true });
  const mod = lowerModuleMir1(fe.hirModules.get('demo:main.ts'), view);
  const heap = instantiateModuleDev(view, mod).find(i => i.defKey.endsWith('#heap'));
  const emitOne = (inst, hot) => {
    const unit = new UnitBuilder('test', checkoutRtBindings(), { dev: true, hot });
    new FuncEmitter(unit, view, inst).emit(hot);
    return unit.finish('').llText;
  };
  const guarded = emitOne(heap, true);
  assert.equal(guarded.match(/br i1 .*label %layout\.\d+, label %migrate\.\d+/g)?.length, 2);
  assert.equal(guarded.match(/call i64 @"lith_hot_field"/g)?.length, 2);
  assert.doesNotMatch(emitOne(heap, false), /lith_hot_field|migrate\.\d+/);
  // Feed a real stack-promoted MIR body to the hot emitter as a separate
  // control. Dev lowering alone does not run stack promotion.
  const promoted = releaseLowering()(view, fe.hirModules).flatMap(m => m.instances).find(i => i.defKey.endsWith('#local'));
  assert.doesNotMatch(emitOne(promoted, false), /%stack\d+ = alloca|lithrt_slot_new/);
  const local = releaseLowering({ disabled: new Set(['m3-sroa-object']) })(view, fe.hirModules).flatMap(m => m.instances).find(i => i.defKey.endsWith('#local'));
  const stack = emitOne(local, true);
  assert.match(stack, /%stack\d+ = alloca/);
  assert.doesNotMatch(stack, /lith_hot_field|migrate\.\d+|ptrtoint ptr %stack/);
  const release = hot => emitDevUnits(fe, { ...manifest, hot }, releaseLowering()).map(u => u.llText);
  const cold = release(false);
  assert.doesNotMatch(cold.join('\n'), /lith_hot|lith_cg_layout_error|migrate\.\d+/);
  assert.deepEqual(release(true), cold);
});
