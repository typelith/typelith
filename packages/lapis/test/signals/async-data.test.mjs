// @lith-internals
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computed, action, Action, signal, effect, scope, batch } from '../../dist/signals/index.js';
const gate = () => Promise.withResolvers();
const drain = async () => { for(let i=0;i<12;i++) await Promise.resolve(); };
const cancelled = p => assert.rejects(p,{name:'AbortError'});

test('async computed is lazy, batches state, keeps successful value on refresh and errors', async () => {
  const jobs=[], seen=[]; let calls=0;
  const c=computed.async(abort=>{calls++; const g=gate(); jobs.push({...g,abort}); return g.promise;});
  assert.equal(calls,0);
  const e=effect(()=>seen.push([c.state,c.value,c.error,c.pending,c.promise]));
  assert.equal(calls,1); const first=c.promise;
  assert.deepEqual(seen.map(x=>x.slice(0,4)),[['pending',undefined,undefined,true]]);
  jobs[0].resolve(10); assert.equal(await first,10);
  assert.deepEqual(seen.at(-1).slice(0,4),['ready',10,undefined,false]);
  const next=c.refresh(); assert.equal(next,c.promise); assert.equal(c.value,10);
  const error=Error('failed'); jobs[1].reject(error); await assert.rejects(next,e=>e===error);
  assert.deepEqual(seen.at(-1).slice(0,4),['error',10,error,false]);
  const retry=c.refresh(); assert.equal(c.error,undefined); jobs[2].resolve(20); assert.equal(await retry,20);
  assert.equal(seen.length,6); e.dispose(); c[Symbol.dispose](); c.dispose();
});
test('dependencies cancel old requests and discard late fulfillment/rejection; after-await reads do not track', async () => {
  const id=signal(0), late=signal(0), jobs=[];
  const c=computed.async(async abort=>{const n=id.value, g=gate(); jobs.push({...g,abort,n}); await g.promise; return n+late.value;});
  const e=effect(()=>c.value), first=c.promise;
  id.value=1; await cancelled(first); assert.equal(jobs[0].abort.aborted,true);
  jobs[0].resolve(); await drain(); assert.equal(c.pending,true);
  jobs[1].resolve(); assert.equal(await c.promise,1);
  late.value=5; assert.equal(jobs.length,2);
  const stale=c.refresh(); const fresh=c.refresh(); await cancelled(stale);
  jobs[2].reject(Error('late')); jobs[3].resolve(); assert.equal(await fresh,6);
  assert.equal(c.error,undefined); e.dispose(); c.dispose();
});
test('idle synchronously or asynchronously, synchronous exceptions, dynamic and chained dependencies', async () => {
  const id=signal(0), other=signal(3); let count=0;
  const a=computed.async(()=>{count++; return id.value===0 ? undefined : Promise.resolve(other.value);});
  assert.equal(a.state,'idle'); await cancelled(a.promise);
  const b=computed.async(()=>a.value===undefined ? undefined : Promise.resolve(a.value*2));
  const e=effect(()=>b.state); assert.equal(b.state,'idle');
  other.value=4; assert.equal(count,1); id.value=1; await drain();
  assert.equal(a.state,'ready'); assert.equal(b.value,8);
  id.value=0; assert.equal(a.state,'idle'); assert.equal(a.value,4);
  const idle=computed.async(()=>Promise.resolve(undefined)); assert.equal(idle.state,'pending'); await cancelled(idle.promise); assert.equal(idle.state,'idle');
  const err=Error('sync'), bad=computed.async(()=>{throw err;}); assert.equal(bad.state,'error'); assert.equal(bad.error,err); await assert.rejects(bad.promise,e=>e===err);
  e.dispose(); a.dispose(); b.dispose(); idle.dispose(); bad.dispose();
});
test('subscriber loss aborts across memo chains, reruns preserve requests, and resubscribe restarts', async () => {
  const jobs=[], toggle=signal(true), tick=signal(0);
  const c=computed.async(abort=>{const g=gate();jobs.push({...g,abort});return g.promise;});
  const memo=computed(()=>c.value), e=effect(()=>{tick.value; if(toggle.value)memo.value;});
  const first=c.promise; tick.value++; assert.equal(jobs.length,1); assert.equal(jobs[0].abort.aborted,false);
  toggle.value=false; assert.equal(jobs[0].abort.aborted,true); await cancelled(first);
  toggle.value=true; assert.equal(jobs.length,2);
  const second=c.promise; e.dispose(); await cancelled(second); assert.equal(jobs[1].abort.aborted,true);
  c.dispose();
});
test('multiple observers and pending validation do not restart unnecessarily; disposal is final', async () => {
  const id=signal(1), parity=computed(()=>id.value%2), jobs=[];
  const root=scope(), c=root.run(()=>computed.async(abort=>{parity.value;const g=gate();jobs.push({...g,abort});return g.promise;}));
  const a=effect(()=>c.value), b=effect(()=>c.pending); a.dispose(); assert.equal(jobs[0].abort.aborted,false);
  id.value=3; assert.equal(jobs.length,1);
  batch(()=>{id.value=4; assert.equal(c.pending,true);}); assert.equal(jobs.length,2);
  root.dispose(); assert.equal(jobs[1].abort.aborted,true); await cancelled(c.promise);
  c.refresh(); id.value=5; assert.equal(jobs.length,2); assert.equal(c.state,'idle'); b.dispose();
  const unused=computed.async(()=>Promise.resolve(1)); unused.dispose(); await cancelled(unused.promise); await cancelled(unused.refresh());
});
test('async computed errors stay in state, outside scope onError', async () => {
  const errors=[], root=scope({onError:e=>errors.push(e)}), c=root.run(()=>computed.async(()=>Promise.reject('data')));
  await assert.rejects(c.promise,e=>e==='data'); assert.equal(c.error,'data'); assert.deepEqual(errors,[]); root.dispose();
});

test('parallel action is a class, pending/input describe outstanding runs; success order and clear', async () => {
  const jobs=[], seen=[];
  const a=action((input,abort)=>{const g=gate();jobs.push({...g,input,abort});return g.promise;});
  assert.ok(a instanceof Action);
  const e=effect(()=>seen.push([a.pending,a.input,a.value,a.error]));
  const p=a.run('a'), q=a.run('b'); assert.equal(jobs.length,2); assert.equal(a.input,'b');
  jobs[1].resolve(2); assert.equal(await q,2); assert.deepEqual(seen.at(-1),[true,'a',2,undefined]);
  jobs[0].resolve(1); assert.equal(await p,1); assert.deepEqual(seen.at(-1),[false,undefined,1,undefined]);
  a.clear(); assert.deepEqual(seen.at(-1),[false,undefined,undefined,undefined]); assert.equal(seen.length,6);
  e.dispose(); a[Symbol.dispose](); a.dispose(); await cancelled(a.run('dead'));
});
test('latest cancels immediately even if producer ignores abort; late outcomes are dropped', async () => {
  const jobs=[], a=action((input,abort)=>{const g=gate();jobs.push({...g,input,abort});return g.promise;},{concurrency:'latest'});
  const p=a.run(1), q=a.run(2); await cancelled(p); assert.equal(jobs[0].abort.aborted,true); assert.equal(a.error,undefined);
  jobs[0].resolve(100); await drain(); assert.equal(a.value,undefined);
  const r=a.run(3); await cancelled(q); jobs[1].reject(Error('stale')); jobs[2].resolve(3); assert.equal(await r,3);
  assert.equal(a.value,3); assert.equal(a.error,undefined); a.dispose();
});
test('drop rejects without changing in-flight input/error or invoking producer', async () => {
  const g=gate(); let calls=0;
  const a=action(()=>{calls++;return g.promise;},{concurrency:'drop'});
  const p=a.run(1); await cancelled(a.run(2)); assert.equal(calls,1); assert.equal(a.input,1); assert.equal(a.error,undefined);
  g.resolve(5); assert.equal(await p,5); assert.equal(await a.run(3),5); assert.equal(calls,2); a.dispose();
});
test('queue is FIFO through failure, input latest queued; abort cancels queued and active work', async () => {
  const jobs=[], a=action((input,abort)=>{const g=gate();jobs.push({...g,input,abort});return g.promise;},{concurrency:'queue'});
  const p=a.run(1), q=a.run(2), r=a.run(3); assert.equal(jobs.length,1); assert.equal(a.input,3);
  jobs[0].reject('one'); await assert.rejects(p,e=>e==='one'); assert.equal(jobs.length,2); assert.equal(a.error,'one');
  jobs[1].resolve(20); assert.equal(await q,20); assert.equal(jobs.length,3); assert.equal(a.error,undefined);
  const queued=a.run(4); a.abort(); await cancelled(r); await cancelled(queued); assert.equal(jobs[2].abort.aborted,true);
  assert.equal(a.pending,false); assert.equal(a.input,undefined); assert.equal(a.value,20);
  jobs[2].resolve(30); await drain(); assert.equal(a.value,20); a.dispose();
});
test('actions are owned, untracked, handle sync throws and clear failure without cancelling', async () => {
  const source=signal(1), jobs=[]; let runs=0;
  const root=scope(), a=root.run(()=>action((input,abort)=>{source.value;const g=gate();jobs.push({...g,abort});return g.promise;}));
  const e=effect(()=>{runs++;a.run(0);}); source.value++; assert.equal(runs,1);
  a.clear(); assert.equal(a.pending,true); root.dispose(); assert.equal(jobs[0].abort.aborted,true); assert.equal(a.pending,false); e.dispose();
  const error=Error('sync'), b=action(()=>{throw error;}); await assert.rejects(b.run(0),e=>e===error); assert.equal(b.error,error);
  b.clear(); assert.equal(b.error,undefined); b.abort(); b.dispose();
});
test('abort propagation, ignored rejected promises are handled, and completed runs are not aborted', async () => {
  let abort, propagated=false;
  const a=action((_input,signal)=>{abort=signal;signal.onabort=()=>{propagated=true;};return new Promise(()=>{});});
  a.run(1); a.abort(); assert.equal(propagated,true); assert.equal(abort.reason.name,'AbortError');
  const b=action(()=>Promise.reject(Error('handled'))); b.run(0); await drain(); assert.equal(b.error.message,'handled');
  let finished;
  const c=action((_i,s)=>{finished=s;return Promise.resolve(1);}); await c.run(0); c.dispose(); assert.equal(finished.aborted,false);
  a.dispose(); b.dispose();
});
test('ordinary computed retains cached value after its last observer leaves', () => {
  let calls=0; const c=computed(()=>{calls++;return 1;});
  const sub=c.subscribe(()=>{}); sub.unsubscribe(); assert.equal(c.value,1); assert.equal(calls,1);
});
test('latest cancellation listeners can start a newer run or dispose without reviving obsolete work', async () => {
  const started=[], jobs=[]; let reentrant;
  const a=action((input,abort)=>{
    started.push(input); const g=gate(); jobs.push(g);
    if(input===1)abort.onabort=()=>{reentrant=a.run(3);};
    return g.promise;
  },{concurrency:'latest'});
  const first=a.run(1), superseded=a.run(2); await cancelled(first); await cancelled(superseded);
  assert.deepEqual(started,[1,3]); assert.equal(a.input,3); jobs[1].resolve(30); assert.equal(await reentrant,30); a.dispose();
  let count=0; const b=action((_i,s)=>{count++;s.onabort=()=>b.dispose();return new Promise(()=>{});},{concurrency:'latest'});
  b.run(1); await cancelled(b.run(2)); assert.equal(count,1); assert.equal(b.pending,false);
});
test('computed cancellation listener reentry cannot overwrite a newer request or restart a dead owner', async () => {
  const jobs=[]; let nested;
  const c=computed.async(abort=>{const g=gate();jobs.push(g);if(jobs.length===1)abort.onabort=()=>{nested=c.refresh();};return g.promise;});
  const first=c.promise, refresh=c.refresh(); await cancelled(first);
  // The superseded request never reaches the producer; refresh observes newest.
  assert.equal(refresh,nested); assert.equal(jobs.length,2); jobs[1].resolve(3); assert.equal(await nested,3); c.dispose();
  let calls=0; const d=computed.async(abort=>{calls++;abort.onabort=()=>d.dispose();return new Promise(()=>{});});
  d.promise; await cancelled(d.refresh()); assert.equal(calls,1); assert.equal(d.pending,false);
});
test('public entry shares synchronous and asynchronous computed on every host', async () => {
  const api=await import('../../dist/signals/index.js');
  assert.equal(api.computed,computed);
  assert.equal(api.computed(()=>3).value,3);
  assert.equal(typeof api.computed.async,'function');
  const value=api.computed.async(async()=>7);
  assert.equal(await value.promise,7);
  assert.equal(value.value,7);
  value.dispose();
});
test('abort listener reads do not become async-computed dependencies', async () => {
  const input=signal(0), incidental=signal(0); let calls=0;
  const c=computed.async(abort=>{input.value;calls++;abort.onabort=()=>{incidental.value;};return new Promise(()=>{});});
  const e=effect(()=>c.value); input.value++; assert.equal(calls,2);
  incidental.value++; assert.equal(calls,2); c.dispose(); e.dispose();
});
