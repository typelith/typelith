import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodeGen } from '../src/emit/functions/m5-codegen.ts';
import { UnitBuilder, NUM_GOFF, NUM_GOFF_TDZ } from '../src/emit/ir/m5-unit.ts';
import { sym } from '../src/emit/ir/m5-mangle.ts';

test('dev globals and TDZ use the defining image descriptor even when slots coincide', () => {
  const unit = new UnitBuilder('macro', undefined, { dev: true });
  const cg = new CodeGen(unit);
  for (const key of ['host#global', 'macro#global']) {
    cg.imageSlot(unit.useNumber(NUM_GOFF, key, '', sym.goff(key)));
    cg.imageSlot(unit.useNumber(NUM_GOFF_TDZ, key, '', sym.goffTdz(key)));
  }
  const ir = unit.finish('').llText + cg.lines.join('\n');
  assert.equal((ir.match(/external hidden constant \{ i32, i32 \}/g) ?? []).length, 4);
  assert.equal((ir.match(/getelementptr inbounds ptr/g) ?? []).length, 4);
  assert.doesNotMatch(ir, /%gbase|call /);
  assert.deepEqual(unit.numberReferences().map(r => r.defKey), ['host#global', 'host#global', 'macro#global', 'macro#global']);
});

test('release globals retain their scalar offsets and one isolate load', () => {
  const unit = new UnitBuilder('release', undefined, { numbering: { value: () => 7 } });
  const cg = new CodeGen(unit);
  assert.equal(unit.useNumber(NUM_GOFF, 'host#global', '', sym.goff('host#global')), '7');
  assert.equal(cg.globalsBase(), '%gbase');
  assert.deepEqual(cg.prologueText(), ['  %gbase = load ptr, ptr %iso, align 8']);
  assert.doesNotMatch(unit.finish('').llText, /external .*lith_goff/);
});

import { checkoutRtBindings } from './support/rt-table.mjs';
import { dispatchFn, propFn } from '../src/emit/objects/m5-tables.ts';

test('epoch-0 root dispatch tables switch directly on %tid in both dev and release without anchor load + sub', () => {
  const input = {
    view: { canonical: d => d, langItem: () => undefined, stdPrototypeMethod: () => undefined },
    classes: [], closures: [], classValueClosures: [], shapes: [{ key: 'macro.shape', typeId: 88, slotCount: 2, fields: [{ name: 'x', slot: 1 }] }],
    classValues: new Map(), globalSlot: new Map(), inheritedStatics: new Map(), nativeClasses: new Map(),
  };
  const dev = new UnitBuilder('dev', checkoutRtBindings(), { dev: true });
  const ir = propFn(dev, input, 'read.x', 'get', 'x');
  assert.match(ir, /switch i32 %tid, label %miss \[ i32 88, label %ty88 \]/);
  assert.doesNotMatch(ir, /lith_tyid|sub i32/);
  assert.equal(dev.numberReferences().length, 0);
  // A patch may add a member to an existing TypeId. Its miss must also consult metadata.
  for (const [body, lookup] of [
    [ir, /lithrt_object_get_property/],
    [propFn(dev, input, 'write.y', 'set', 'y'), /lithrt_object_set/],
    [dispatchFn(dev, input, 'call.y', 'y', 0), /lithrt_object_get_property/],
  ]) {
    assert.match(body.slice(body.indexOf('miss:')), lookup);
    assert.doesNotMatch(body, /icmp ult i32 %tid/);
  }
  const release = propFn(new UnitBuilder('release', checkoutRtBindings(), { numbering: { value: () => 88 } }), input, 'read.x', 'get', 'x');
  assert.match(release, /switch i32 %tid, label %miss \[ i32 88, label %ty88 \]/);
  assert.doesNotMatch(release, /lith_tyid|sub i32/);
});

test('dev `in` keeps own-member semantics for epoch-0 rows; only patch-registered rows ask the runtime', () => {
  const input = {
    view: { canonical: d => d, langItem: () => undefined, stdPrototypeMethod: () => undefined },
    classes: [], closures: [], classValueClosures: [], shapes: [{ key: 'macro.shape', typeId: 88, slotCount: 2, fields: [{ name: 'x', slot: 1 }] }],
    classValues: new Map(), globalSlot: new Map(), inheritedStatics: new Map(), nativeClasses: new Map(),
  };
  const ir = propFn(new UnitBuilder('dev', checkoutRtBindings(), { dev: true }), input, 'has.m', 'has', 'm');
  const at = text => { const i = ir.indexOf(text); assert.ok(i >= 0, text + '\n' + ir); return i; };
  assert.match(ir, /icmp ult i32 %tid, %t\d+/);
  assert.ok(at('has.patched:') < at('lithrt_object_has_property'));
  assert.ok(at('has.resident:') < ir.lastIndexOf('lithrt_object_ext_has'));
  assert.doesNotMatch(propFn(new UnitBuilder('release', checkoutRtBindings(), { numbering: { value: () => 88 } }), input, 'has.m', 'has', 'm'), /lithrt_object_has_property/);
});
