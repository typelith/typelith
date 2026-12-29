// @lith-internals
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as api from '../../dist/signals/tracked.js';
// The fixture (decorators.ts: standard decorators, `using`) is compiled here by tsc with test/signals/tsconfig.json
// (outDir out/signals/test), type-checked against the sources, then run against the built package (dist/).
const tsc = fileURLToPath(new URL('../../../../node_modules/typescript7/bin/tsc',import.meta.url));
execFileSync(process.execPath,[tsc,'-p',fileURLToPath(new URL('./tsconfig.json',import.meta.url))],{stdio:'inherit'});
const fixture = new URL('../../../../out/signals/decorators.mjs',import.meta.url);
const compiled = new URL('../../../../out/signals/test/packages/lapis/test/signals/decorators.js',import.meta.url);
writeFileSync(fixture,readFileSync(compiled,'utf8').replaceAll('../../src/signals/','../../packages/lapis/dist/signals/'));
const {verifyDecorators,verifyUsing,verifyAwaitUsing} = await import(fixture.href);
test('standard decorators: accessors, per-instance memo, batch and untracked',verifyDecorators);
test('using disposes Effect Scope Subscription',verifyUsing);
test('exact tracked exports; invalid decorator locations rejected',()=>{
  assert.deepEqual(Object.keys(api).sort(),['batched','cached','tracked']);
  assert.throws(()=>api.tracked({}, {kind:'field'}),/accessor/);
  assert.throws(()=>api.cached(()=>0, {kind:'method'}),/getter/);
  assert.throws(()=>api.batched(()=>0, {kind:'getter'}),/method/);
  assert.throws(()=>api.tracked({x:1}));
});

test('await using waits for Scope async cleanup',verifyAwaitUsing);
