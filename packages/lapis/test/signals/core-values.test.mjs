// @lith-internals
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../../dist/signals/index.js';
const {signal, computed, effect, batch, untracked, scope} = api;

test('exact core exports and property API', () => {
  assert.deepEqual(Object.keys(api).sort(), ['Scope','Action','action','batch','batched','cached','computed','defer','effect','scope','signal','tracked','untracked'].sort());
  const s = signal(1);
  assert.equal(s.get, undefined); assert.equal(s.set, undefined); assert.equal(s.update, undefined);
});
test('synchronous signal, equality, NaN, custom comparator', () => {
  const s = signal(1), seen = [];
  const sub = s.subscribe(v => seen.push(v));
  s.value = 1; s.value = 2; s.value = NaN; s.value = NaN;
  assert.deepEqual(seen, [1,2,NaN,NaN]); sub.unsubscribe();
  const a = signal({n: 1}, {equals: (a,b) => a.n === b.n});
  let runs = 0;
  const e = effect(() => { a.value; runs++; });
  a.value = {n:1}; a.value = {n:2}; assert.equal(runs,2); e.dispose();
  const z = signal(-0); let zs = 0; const ze = effect(() => { z.value; zs++; });
  z.value = 0; assert.equal(zs,1); ze.dispose();
});
test('computed is lazy cached, previous value, custom equality', () => {
  const s = signal(1), previous = [];
  let runs = 0;
  const c = computed(prev => { runs++; previous.push(prev); return s.value * 2; });
  assert.equal(runs,0); assert.equal(c.value,2); assert.equal(c.value,2); assert.equal(c.peek(),2);
  s.value = 2; assert.equal(runs,1); assert.equal(c.value,4);
  assert.deepEqual(previous,[undefined,2]);
  const equal = computed(() => ({parity: s.value % 2}), {equals: (a,b) => a.parity === b.parity});
  let out = 0; const e = effect(() => { equal.value; out++; });
  s.value = 4; assert.equal(out,1); s.value = 5; assert.equal(out,2); e.dispose();
});
test('peek and untracked reads do not collect dependencies', () => {
  const a = signal(0), b = signal(0), c = computed(() => b.value + 1);
  let runs = 0;
  const e = effect(() => { runs++; a.value; b.peek(); c.peek(); untracked(() => b.value); });
  b.value++; assert.equal(runs,1); a.value++; assert.equal(runs,2);
  assert.throws(() => untracked(() => { throw Error('x'); }), /x/);
  e.dispose();
});
test('dynamic dependencies, repeated reads and diamond are glitch free', () => {
  const s = signal(1), left = computed(() => s.value * 2), right = computed(() => s.value + 1);
  const diamond = computed(() => left.value + right.value), seen = [];
  const e = effect(() => seen.push([s.value, diamond.value, left.value, right.value, s.value]));
  s.value = 2;
  assert.deepEqual(seen, [[1,4,2,2,1],[2,7,4,3,2]]); e.dispose();
  const select = signal(true), x = signal(1), y = signal(2);
  const c = computed(() => select.value ? x.value : y.value);
  const logs = []; const stop = c.subscribe(v => logs.push(v));
  select.value = false; x.value = 3; y.value = 4;
  assert.deepEqual(logs,[1,2,4]); stop.unsubscribe();
});
test('unchanged computed stops downstream recomputation', () => {
  const s = signal(0); let runs = 0, derived = 0;
  const a = computed(() => s.value % 2);
  const b = computed(() => { derived++; return a.value + 1; });
  const e = effect(() => { b.value; runs++; });
  s.value = 2; assert.equal(runs,1); assert.equal(derived,1);
  s.value = 3; assert.equal(runs,2); assert.equal(derived,2); e.dispose();
});
test('computed retries after failure and detects circular reads', () => {
  let fail = true;
  const c = computed(() => { if (fail) throw Error('retry'); return 3; });
  assert.throws(() => c.value, /retry/); fail = false; assert.equal(c.value,3);
  const a = computed(() => b.value), b = computed(() => a.value);
  assert.throws(() => a.value, /Circular computed dependency/);
});
test('await does not retain tracking or owner', async () => {
  const a = signal(0), b = signal(0); let runs = 0;
  const e = effect(async () => { a.value; runs++; await Promise.resolve(); b.value; assert.equal(api.Scope.current(),undefined); });
  await Promise.resolve(); b.value++; assert.equal(runs,1); a.value++;
  await Promise.resolve(); assert.equal(runs,2); e.dispose();
});
test('scope.run isolates tracking and untracked preserves ownership', () => {
  const s = signal(0), root = scope(); let runs = 0;
  const e = effect(() => { runs++; root.run(() => s.value); });
  s.value++; assert.equal(runs,1); e.dispose(); root.dispose();
});

test('nested computed errors retry through pending validation', () => {
  const s=signal(0), inner=computed(()=>{if(s.value===1)throw Error('nested');return s.value;});
  const outer=computed(()=>inner.value+1), seen=[];
  const e=effect(()=>seen.push(outer.value));
  assert.throws(()=>{s.value=1;},/nested/);s.value=2;assert.deepEqual(seen,[1,3]);e.dispose();
});
