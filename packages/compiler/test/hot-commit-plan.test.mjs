import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devEmitContext } from '../src/driver/pipeline.ts';
import { planPatchSteps } from '../src/emit/hot-reload/hot-commit-plan.gen.ts';
import { HOT_ABORTED_INIT, HOT_APPLIED } from '../src/emit/ir/m5-abi.gen.ts';
import { emitReplacementUnit } from '../src/emit/runtime/m5-program-units.ts';
import { llGlobal, sym } from '../src/emit/ir/m5-mangle.ts';
import { FK_INIT } from '../src/mir/ir/body.ts';
import { instantiateModuleDev, lowerModuleMir1 } from '../src/mir/pipeline/dev-pipeline.ts';
import { openLlvm } from '../../host-node/src/libllvm.mjs';
import { checkoutAbi } from './support/rt-table.mjs';
import { compileSource } from './support/front-end.mjs';

test('Engine-HotReload transaction printer preserves every slot and initializer in plan order', async () => {
  const fe = await compileSource(`import { b } from "./other.js";
    export function a(): number { return 17; }
    console.log(a() + b());`, { stdClosure: true }, {
    'other.ts': 'export function b(): number { return 23; } console.log(b());',
  });
  const ctx = devEmitContext(fe, {
    layoutHash: 1n, layoutSymbol: 'lith_layout_v1', hot: true,
    abi: checkoutAbi,
  });
  const instances = ['demo:other.ts', 'demo:main.ts'].flatMap(key =>
    instantiateModuleDev(ctx.view, lowerModuleMir1(fe.hirModules.get(key), ctx.view)));
  const fns = instances.filter(f => /#(a|b)$/.test(f.defKey));
  const inits = instances.filter(f => f.func.kind === FK_INIT);
  assert.equal(fns.length, 2);
  assert.equal(inits.length, 2);
  const llvm = openLlvm();
  try {
    for (const active of [[], inits]) {
      const patch = emitReplacementUnit(ctx.view, [...fns, ...active], 7, ctx.rt, ctx.native);
      const mod = llvm.parse(Buffer.from(patch.llText), 'transaction.ll');
      try { mod.verify(); } finally { mod.dispose(); }
      const ir = patch.llText.split('define i32 @"lith_patch_apply$v7"')[1].split('\n}')[0];
      const saved = [...ir.matchAll(/(%[.\w]+) = load ptr, ptr (@".+?")/g)];
      const writes = [...ir.matchAll(/store ptr (.+?), ptr (@".+?")/g)];
      const calls = [...ir.matchAll(/(%[.\w]+) = call (i\d+) (@".+?")\(ptr %iso\)/g)];
      const slots = fns.map(f => llGlobal(sym.fslot(f.defKey)));
      assert.deepEqual(saved.map(m => m[2]), slots);
      assert.deepEqual(writes.slice(0, slots.length).map(m => m.slice(1)),
        fns.map((f, n) => [llGlobal(sym.fnImpl(f.defKey, 7)), slots[n]]));
      assert.deepEqual(writes.slice(slots.length).map(m => m.slice(1)), active.length ? saved.map(m => m.slice(1)) : []);
      assert.deepEqual(calls.map(m => m[3]), active.map(f => llGlobal(sym.fn(f.defKey))));
      for (const [call, flag, type] of calls) {
        assert.equal(type, 'i1');
        assert.ok(ir.includes(`${call}\n  br i1 ${flag}, label %abort.${HOT_ABORTED_INIT}, label %`));
      }
      const offsets = {
        saveSlots: saved.map(m => m.index),
        publish: writes.slice(0, slots.length).map(m => m.index),
        callModuleInit: calls.map(m => m.index),
        refresh: [ir.indexOf('@lithrt_fire_hot_reload')],
        applied: [ir.indexOf(`ret i32 ${HOT_APPLIED}`)],
        abortInit: [ir.indexOf(`abort.${HOT_ABORTED_INIT}:`)],
        restoreSavedSlots: writes.slice(slots.length).map(m => m.index),
        releaseException: [ir.indexOf('@lithrt_isolate_exception')],
        abortedInit: [ir.indexOf(`ret i32 ${HOT_ABORTED_INIT}`)],
      };
      let last = -1;
      for (const { tag, index } of planPatchSteps(false, false, active.map((_, n) => n))) {
        for (const at of tag === 'callModuleInit' ? [offsets[tag][index]] : offsets[tag]) {
          assert.ok(at > last, `missing or reordered ${tag} in ${ir}`);
          last = at;
        }
      }
      if (!active.length) assert.doesNotMatch(ir, /abort\.|isolate_exception/);
    }
  } finally { llvm.close(); }
});
