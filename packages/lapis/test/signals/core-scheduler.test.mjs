// @lith-internals
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signal, computed, effect, batch, scope, defer } from '../../dist/signals/index.js';
import { tracked } from '../../dist/signals/tracked.js';

test('nested batch flushes once, returns value, still tracks reads', () => {
  const a = signal(0); const log = []; const e = effect(() => log.push(a.value));
  assert.equal(batch(() => { a.value = 1; batch(() => { a.value = 2; }); assert.deepEqual(log,[0]); return 7; }),7);
  assert.deepEqual(log,[0,2]); e.dispose();
  let count = 0; const b = effect(() => batch(() => { a.value; count++; }));
  a.value++; assert.equal(count,2); b.dispose();
  const c = effect(() => log.push(a.value));
  assert.throws(() => batch(() => { a.value=4; throw Error('body'); }), /body/);
  assert.equal(log.at(-1),4); c.dispose();
});
test('parent before child, then creation order independent of writes', () => {
  const a = signal(0), b = signal(0), log = [];
  const root = scope();
  root.run(() => {
    effect(() => { log.push('parent:'+a.value); effect(() => {log.push('child:'+b.value); defer(() => log.push('child cleanup'));}); });
    effect(() => log.push('sibling:'+b.value));
    effect(() => log.push('last:'+a.value));
  });
  log.length=0; batch(() => { b.value++; a.value++; });
  assert.deepEqual(log,['child cleanup','parent:1','child:1','sibling:1','last:1']); root.dispose();
});
test('unhandled effect errors rethrow after remaining flush; state recovers', () => {
  const a = signal(0), log = [], root = scope();
  root.run(() => {
    effect(() => { const v=a.value; log.push('first:'+v); if (v===1) throw Error('first'); });
    effect(() => { const v=a.value; log.push('second:'+v); if (v===1) throw Error('second'); });
    effect(() => log.push('third:'+a.value));
  });
  assert.throws(() => { a.value=1; }, /first/);
  assert.deepEqual(log.slice(-3),['first:1','second:1','third:1']);
  a.value=2; assert.deepEqual(log.slice(-3),['first:2','second:2','third:2']); root.dispose();
  assert.throws(() => effect(() => { throw undefined; }), e => e===undefined);
});
test('nearest scope catches errors; handler errors route outward', () => {
  const seen=[], a=signal(0); const outer=scope({onError:e=>seen.push('outer:'+e.message)});
  outer.run(() => {
    const middle=scope(); middle.run(() => {
      const inner=scope({onError:e=>{seen.push('inner:'+e.message); if(e.message==='one') throw Error('handler');}});
      inner.run(() => effect(() => { if(a.value===1) throw Error('one'); if(a.value===2) throw Error('two'); }));
    });
  });
  a.value=1; a.value=2; assert.deepEqual(seen,['inner:one','outer:handler','inner:two']); outer.dispose();
  assert.throws(() => scope({onError:()=>{throw Error('handler');}}).run(() => effect(()=>{throw Error('body');})),/handler/);
});
test('computed failures in pending validation do not break scheduler', () => {
  const s=signal(0), c=computed(()=>{if(s.value===1)throw Error('memo'); return s.value;});
  const seen=[], e=effect(()=>seen.push(c.value));
  assert.throws(()=>{s.value=1;},/memo/); s.value=2;
  assert.deepEqual(seen,[0,2]); e.dispose();
});
test('self writes rerun, bounded to 100 with fixed message and recover', () => {
  const s=signal(0), seen=[];
  const e=effect(()=>{seen.push(s.value); if(s.value<3) s.value++;});
  assert.deepEqual(seen,[0,1,2,3]); e.dispose();
  const bad=signal(0); let runs=0;
  assert.throws(()=>effect(()=>{runs++; bad.value++;}),{message:'Reactive effect exceeded 100 reruns per flush'});
  assert.equal(runs,101); bad.value=0;
  const good=signal(0), log=[]; const stop=effect(()=>log.push(good.value));
  good.value=1; assert.deepEqual(log,[0,1]); stop.dispose();
});
test('reentrant writes and read-write-read stabilize without redundant rerun', () => {
  const s=signal(0), t=signal(0); let n=0;
  const e=effect(()=>{n++; if(s.value===0) {s.value=1; s.value;} });
  assert.equal(n,1); e.dispose();
  const root=scope(), log=[];
  root.run(()=>{effect(()=>{if(s.value===2)t.value=2;});effect(()=>log.push(t.value));});
  s.value=2; assert.deepEqual(log,[0,2]); root.dispose();
});

test('a throwing computed does not starve the other dependencies', () => {
  const a = signal(0), b = signal(0), seen = [], errors = [];
  const A = computed(() => { if (a.value === 1) throw new Error('A'); return 0; });
  const B = computed(() => b.value);
  const s = scope({ onError: e => errors.push(e.message) });
  s.run(() => effect(() => { let x; try { x = A.value; } catch { x = -1; } seen.push([x, B.value]); }));
  batch(() => { a.value = 1; b.value = 1; });
  b.value = 2;
  assert.deepEqual(seen, [[0, 0], [-1, 1], [-1, 2]]);
  assert.deepEqual(errors, []);
  s.dispose();
});

test('many collection changes queued before a flush are not a runaway effect', () => {
  const list = tracked.Array([]), total = signal(0);
  list.subscribe((_, change) => { if (change) total.value += change.added.length; });
  let last; const e = effect(() => { last = total.value; });
  batch(() => { for (let i = 0; i < 150; i++) list.push(i); });
  assert.equal(last, 150);
  e.dispose();
});
