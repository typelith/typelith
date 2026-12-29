import assert from 'node:assert/strict';
import { it } from 'node:test';
import { compileSource } from './support/front-end.mjs';
import { devEmitContext } from '../src/driver/pipeline.ts';
import { lowerProgramDev } from '../src/mir/pipeline/dev-pipeline.ts';
import { referencesOf } from '../src/mir/legalization/m4-references.ts';
it('MIR owns per-function references before emission, including repeated targets and method reads', async () => {
  const fe = await compileSource(`
    function shared(x: number) { return x + 1; }
    export function first(x: number) { return shared(x); }
    export function second(a: number[]) { const f = a['join']; return f.call(a, '|') + shared(2); }
    console.log(first(1), second([1, 2]));
  `, { stdClosure: true });
  const ctx = devEmitContext(fe, { layoutHash: 0n, layoutSymbol: 'layout_test' });
  const mods = lowerProgramDev(ctx.view, fe.hirModules);
  const main = mods.find(m => m.mir1.moduleKey === 'demo:main.ts');
  const refs = name => referencesOf(ctx.view, main.instances.find(i => i.defKey === 'demo:main.ts#' + name));
  assert.ok(refs('first').defs.has('demo:main.ts#shared'));
  assert.ok(refs('second').defs.has('demo:main.ts#shared'));
  assert.ok(refs('second').reads.has('join'));
  assert.equal(refs('first').reads.size, 0);
});
