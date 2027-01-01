import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closureCallFn, dispatchFn, emitHotAdapters, emitPatchSelectors, propFn } from '../src/emit/objects/m5-tables.ts';
import { CG_CALL, llGlobal, sym } from '../src/emit/ir/m5-mangle.ts';
import { MirIce } from '../src/mir/verification/ice.ts';
import { UnitBuilder } from '../src/emit/ir/m5-unit.ts';
import { checkoutRtBindings } from './support/rt-table.mjs';
import { openLlvm } from '../../host-node/src/libllvm.mjs';

const input = {
  view: { stdPrototypeMethod: () => undefined },
  shapes: [{ key: 'shape', typeId: 32, fields: [{ name: 'run', slot: 1 }], slotCount: 2 }],
  classes: [], closures: [], classValueClosures: [], classValues: new Map(), globalSlot: new Map(), nativeClasses: new Map(),
};

function verify(ir) {
  const llvm = openLlvm();
  try {
    const mod = llvm.parse(Buffer.from(ir), 'hot-dispatch.ll');
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
}

test('H2 existing dispatch and write tables have byte-identical entry, switch and hit blocks', () => {
  const rt = checkoutRtBindings();
  for (const write of [true, false]) {
    function table(hot, numbering) {
      const unit = new UnitBuilder('tables', rt, { dev: !numbering, hot, numbering });
      const ir = write ? propFn(unit, input, 'table', 'set', 'run') : dispatchFn(unit, input, 'table', 'run', 2);
      if (!write) closureCallFn(unit, input);
      verify(unit.finish('').llText);
      return ir;
    }
    const cold = table(false), hot = table(true);
    const release = { value: () => 32 };
    assert.equal(table(true, release), table(false, release), 'release IR ignores archive hot capability');
    const hit = ir => ir.slice(0, ir.indexOf(write ? '\nmiss:' : '\nnonobj:'));
    assert.match(hit(hot), /switch i32 %tid, label %miss \[ i32 32,/);
    assert.equal(hit(hot), hit(cold));
    assert.doesNotMatch(cold, /lith_cg_set_property|%patched/);
    // A call asks the metadata of the receiver in every dev table, so that of a patched type needs no code of its own.
    if (!write) { assert.equal(hot, cold); continue; }
    assert.match(hot, /miss:\n  %base = load i32, ptr @"lith_type_count", align 4\n  %patched = icmp uge i32 %tid, %base\n  br i1 %patched, label %dynamic, label %original/);
    assert.match(hot, /call i32 @"lith_cg_set_property"/);
  }
});

test('H2 new selectors are runtime stubs with flat and spread arguments and no old type switch', () => {
  const rt = checkoutRtBindings();
  const root = new UnitBuilder('root', rt, { dev: true, hot: true });
  const adapters = emitHotAdapters(root);
  const ir = root.finish('').llText;
  verify(ir);
  assert.match(ir, /call i32 @lithrt_object_set/);
  const unit = new UnitBuilder('patch', rt, { dev: true, remote: true });
  for (const [argc, spread] of [[0, false], [2, false], [2, true]]) {
    unit.useDispatch('fresh', argc, sym.dispatch('fresh', argc, spread), spread);
  }
  for (const kind of ['get', 'set', 'has']) unit.useProp(kind, 'fresh', sym.prop(kind, 'fresh'));
  const added = [];
  emitPatchSelectors(unit, input, unit.symbolTable(), () => false, added);
  const patch = unit.finish('').llText;
  verify(patch);
  assert.equal(added.length, 6);
  assert.match(patch, /call i64 @lithrt_object_get_property/);
  assert.doesNotMatch(patch, /switch i32 %tid|lith_type_count/);
  for (const name of adapters) assert.ok(patch.includes('call ' + (name.endsWith('property') ? 'i32' : 'i64') + ' @"' + name + '"'));
});

test('A01 a call of a new selector goes through the checked boxed call, never lith_cg_call', () => {
  const rt = checkoutRtBindings();
  const patch = new UnitBuilder('patch', rt, { dev: true, remote: true });
  patch.useDispatch('fresh', 1, sym.dispatch('fresh', 1, false), false);
  emitPatchSelectors(patch, input, patch.symbolTable(), () => false, []);
  const body = patch.finish('').llText;
  verify(body);
  assert.match(body, /%\S+ = call i64 @lithrt_object_get_property\(/);
  assert.match(body, /call i64 @"lith_cg_call_value"\(ptr %iso, i64 %\S+, i64 %self, ptr %\S+, i32 1\)/);
  assert.ok(!body.includes(`${llGlobal(CG_CALL)}(`), 'the NaN-boxed property never reaches the ClosureObject* entry');
  // Root and dispatch tables in one unit: the exported reference must agree with the definition next to it.
  const unit = new UnitBuilder('root', rt, { dev: true, hot: true });
  closureCallFn(unit, input);
  emitHotAdapters(unit);
  const ir = unit.finish('').llText;
  verify(ir);
  // The boxed entry is shared by the root image, so it is hidden rather than internal; it rejects non-closures first.
  assert.match(ir, /define hidden i64 @"lith_cg_call_value"\(ptr %iso, i64 %self,/);
  // A separate root unit (the real layout) declares it with the same boxed signature and still accepts the real
  // ClosureObject* reference of the hot symbol table.
  const root = new UnitBuilder('root', rt, { dev: true, hot: true });
  emitHotAdapters(root);
  root.useExternFn(CG_CALL, 'i64', ['ptr', 'ptr', 'i64', 'ptr', 'i32']);
  assert.match(root.finish('').llText, /^declare i64 @"lith_cg_call_value"\(ptr, i64, i64, ptr, i32\)$/m);
  // The old adapter's reference (a boxed i64 where lith_cg_call takes a ClosureObject*) is now a compile-time stop.
  const old = new UnitBuilder('root', rt, { dev: true, hot: true });
  old.useExternFn(CG_CALL, 'i64', ['ptr', 'i64', 'i64', 'ptr', 'i32']);
  assert.throws(() => old.useExternFn(CG_CALL, 'i64', ['ptr', 'ptr', 'i64', 'ptr', 'i32']), err => err instanceof MirIce);
});
