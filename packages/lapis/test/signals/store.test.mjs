// @lith-internals
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signal, computed, effect, scope } from '../../dist/signals/index.js';
function subscribe(store, run) {
  const sub=store.subscribe(run,()=>{throw Error('extra argument must be ignored');});
  return typeof sub==='function' ? sub : ()=>sub.unsubscribe();
}
function get(store) { let value; const stop=subscribe(store,v=>{value=v;}); stop(); return value; }

test('Svelte get accepts function or Subscription; immediate then every change', () => {
  assert.equal(get({subscribe(fn){fn(7);return ()=>{};}}),7);
  const s=signal(1), c=computed(()=>s.value*2), seen=[];
  assert.equal(get(s),1); assert.equal(get(c),2);
  const stop=subscribe(c,v=>seen.push(v)); s.value=2; stop(); stop(); s.value=3;
  assert.deepEqual(seen,[2,4]);
  const sub=s.subscribe(v=>seen.push(v)); sub[Symbol.dispose](); s.value=4;
  assert.deepEqual(seen,[2,4,3]);
});
test('subscriber callbacks are untracked and subscriptions follow owner', () => {
  const s=signal(0), other=signal(0); let n=0;
  const root=scope(); root.run(()=>s.subscribe(()=>{other.value; n++;}));
  other.value++; assert.equal(n,1); s.value++; assert.equal(n,2); root.dispose(); s.value++; assert.equal(n,2);
});
