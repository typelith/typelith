import { programViewOf } from "../src/mir/ir/program-view.ts";
// Hot reload's function fingerprint hashes MirBody's tables directly (mir/analysis/body-hash.ts),
// with snapshot-local type / string / definition ids replaced by canonical keys.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileSource } from './support/front-end.mjs';
import { lowerModuleMir1 } from '../src/mir/pipeline/dev-pipeline.ts';
import { mirFuncDigest } from '../src/mir/analysis/body-hash.ts';
import { asLocalTypeId } from '../src/hir/ids.ts';

async function digests(source) {
  const fe = await compileSource(source, { stdClosure: true });
  const seg = fe.hirModules.get('demo:main.ts');
  const mir = lowerModuleMir1(seg, programViewOf(fe.program));
  const keys = { type: id => seg.types.canonKeyOf(asLocalTypeId(id)), str: id => mir.string(id), def: idx => mir.def(idx) };
  const out = new Map();
  for (const fn of mir.funcs) {
    const def = mir.def(fn.defIdx);
    out.set(def.slice(def.indexOf('#') + 1), mirFuncDigest(fn, keys));
  }
  return out;
}

test('digests are stable, change with the body, and ignore snapshot-local numbering', async () => {
  const base = 'export function f(a: number[]) { return a.length + 1; }\nexport function g() { return "x"; }';
  const one = await digests(base), two = await digests(base);
  assert.deepEqual([...one], [...two]);
  const edited = await digests(base.replace('+ 1', '+ 2'));
  const changed = [...one.keys()].filter(k => edited.get(k) !== one.get(k));
  assert.equal(changed.length, 1, 'only f changed: ' + changed.join(', '));
  assert.match(changed[0], /\bf$/);
  // New declarations ahead of f renumber the module's local types and strings; f lowers to the same code.
  const shifted = await digests(
    'interface P { readonly name: string; readonly tags: string[] }\n' +
    'export function h(p: P) { return p.name + p.tags.length + "y"; }\n' + base,
  );
  for (const [key, digest] of one) assert.equal(shifted.get(key), digest, key);
});
