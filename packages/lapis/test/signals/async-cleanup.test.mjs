// @lith-internals
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { scope, defer, effect, signal } from '../../dist/signals/index.js';
const gate = () => Promise.withResolvers();

test('scope starts reverse cleanups in parallel, awaits descendants and is dead immediately', async () => {
  const root=scope(), a=gate(), b=gate(), log=[]; let child;
  root.run(()=>{
    defer(()=>{log.push('first'); return a.promise;});
    effect(()=>{ child=scope(); child.run(()=>defer({[Symbol.asyncDispose](){log.push('child'); return b.promise;}})); });
    defer({[Symbol.dispose](){log.push('last');}});
  });
  const done=root[Symbol.asyncDispose]();
  assert.equal(done,root[Symbol.asyncDispose]()); root.dispose();
  assert.deepEqual(log,['last','child','first']);
  assert.throws(()=>root.run(()=>{}),/disposed/); assert.throws(()=>child.run(()=>{}),/disposed/);
  let finished=false; done.then(()=>finished=true);
  a.resolve(); await Promise.resolve(); assert.equal(finished,false);
  b.resolve(); await done; assert.equal(finished,true);
  await child[Symbol.asyncDispose]();
});
test('settle all failures, aggregate descendants, and handle nearest errors', async () => {
  const root=scope(), a=gate(), b=gate(), errors=[Error('a'),Error('b')];
  root.run(()=>{defer(()=>a.promise); scope().run(()=>defer(()=>b.promise));});
  const done=root[Symbol.asyncDispose](); let finished=false; done.catch(()=>finished=true);
  a.reject(errors[0]); for(let i=0;i<5;i++) await Promise.resolve(); assert.equal(finished,false);
  b.reject(errors[1]); await assert.rejects(done,e=>e instanceof AggregateError && errors.every(x=>e.errors.includes(x)));
  const log=[], outer=scope({onError:e=>log.push(e)});
  outer.run(()=>scope({onError:()=>{throw 'outer';}}).run(()=>defer(()=>Promise.reject('inner'))));
  await outer[Symbol.asyncDispose](); assert.deepEqual(log,['outer']);
  const sync=scope(); sync.run(()=>defer(()=>{throw undefined;}));
  await assert.rejects(sync[Symbol.asyncDispose](),e=>e===undefined);
});
test('sync dispose exposes async errors as unhandled rejection', () => {
  for (const cleanup of ["()=>Promise.reject(Error('async-cleanup'))", "()=>{throw Error('async-cleanup');}"]) {
    const script=`import {scope,defer} from './packages/lapis/dist/signals/index.js'; const s=scope(); s.run(()=>defer(${cleanup})); s.dispose();`;
    const result=spawnSync(process.execPath,['--unhandled-rejections=strict','--input-type=module','-e',script],{cwd:new URL('../../../../',import.meta.url),encoding:'utf8'});
    assert.notEqual(result.status,0); assert.match(result.stderr,/async-cleanup/);
  }
});
test('effect rejects AsyncDisposable immediately and promise cleanup after remaining flush jobs', async () => {
  const errors=[], root=scope({onError:e=>errors.push(e.message)}), tick=signal(0), log=[];
  root.run(()=>{
    effect(()=>defer({[Symbol.asyncDispose](){throw Error('never');}}));
    effect(()=>{tick.value; defer(()=>Promise.reject(Error('consumed')));});
    effect(()=>{log.push(tick.value);});
  });
  tick.value++; root.dispose();
  assert.deepEqual(log,[0,1]); assert.equal(errors.length,3); assert.ok(errors.every(e=>e==='Async cleanup is not allowed in an effect'));
  const s=signal(0), e=effect(()=>{s.value; defer(()=>Promise.resolve());});
  assert.throws(()=>s.value++,/Async cleanup/); assert.throws(()=>e.dispose(),/Async cleanup/);
  assert.equal(Symbol.asyncDispose in e,false);
  await Promise.resolve();
});
test('thenables, dual disposable priority, sync-then-async idempotency and reentry', async () => {
  const s=scope(), log=[]; let reentered;
  s.run(()=>{
    defer(()=>({then(resolve){log.push('then'); resolve();}}));
    defer({[Symbol.dispose](){log.push('sync');},[Symbol.asyncDispose](){log.push('async'); return Promise.resolve();}});
    defer(()=>{reentered=s[Symbol.asyncDispose]();});
  });
  s.dispose(); const done=s[Symbol.asyncDispose](); assert.equal(done,reentered); await done;
  assert.deepEqual(log,['async','then']);
});
test('parent also awaits a child whose synchronous disposal already started', async () => {
  const root=scope(), g=gate(); let child;
  root.run(()=>{child=scope();child.run(()=>defer(()=>g.promise));});
  child.dispose(); const done=root[Symbol.asyncDispose](); let finished=false;
  done.then(()=>finished=true); for(let i=0;i<5;i++) await Promise.resolve(); assert.equal(finished,false);
  g.resolve(); await done; assert.equal(finished,true);
});
test('mixed sync/async errors aggregate after all work, with nearest handlers only once', async () => {
  const root=scope(), g=gate(), synchronous=Error('sync'), asynchronous=Error('async');
  root.run(()=>{
    defer(()=>{throw synchronous;});
    defer(()=>g.promise);
  });
  const done=root[Symbol.asyncDispose](); let settled=false;
  done.catch(()=>settled=true); for(let i=0;i<5;i++)await Promise.resolve(); assert.equal(settled,false);
  g.reject(asynchronous); await assert.rejects(done,e=>e instanceof AggregateError && e.errors.includes(synchronous) && e.errors.includes(asynchronous));
  const log=[], parent=scope({onError:e=>log.push(['parent',e])}); let child;
  parent.run(()=>{child=scope({onError:e=>log.push(['child',e])});child.run(()=>defer(()=>Promise.reject('handled')));});
  child.dispose(); await parent[Symbol.asyncDispose](); assert.deepEqual(log,[['child','handled']]);
});
test('disposal runs without tracking or ownership; plain sync return values remain compatible', async () => {
  const trigger=signal(0), cleanupRead=signal(0), log=[]; let calls=0;
  const e=effect(()=>{
    calls++;trigger.value; const s=scope();
    s.run(()=>{defer(()=>false); defer(()=>null); defer(()=>{cleanupRead.value;assert.throws(()=>defer(()=>{}),/active owner/);log.push('clean');});});
  });
  trigger.value++; cleanupRead.value++; assert.equal(calls,2); e.dispose(); assert.deepEqual(log,['clean','clean']);
  const s=scope(); await s[Symbol.asyncDispose]();
});
test('descendant cleanup can dispose its ancestor again without a waiting cycle', async () => {
  const root=scope(); let child;
  root.run(()=>{child=scope();child.run(()=>defer(()=>root.dispose()));});
  await root[Symbol.asyncDispose](); await child[Symbol.asyncDispose]();
});

// (TSS1082): inherited cleanup keeps the concrete scope owner.
test('a Scope subclass awaits its inherited async cleanup', async () => {
  const { Scope } = await import('../../dist/signals/core.js');
  class DerivedScope extends Scope {}
  const root = new DerivedScope(), pending = gate();
  root.run(() => defer(() => pending.promise));
  let settled = false;
  const done = root[Symbol.asyncDispose]().then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  pending.resolve();
  await done;
  assert.equal(settled, true);
});

test('async cleanup returning its own or an ancestor asyncDispose promise resolves without deadlock', async () => {
  const selfScope = scope();
  selfScope.run(() => {
    defer(() => selfScope[Symbol.asyncDispose]());
  });
  await selfScope[Symbol.asyncDispose]();

  const root = scope();
  let child;
  root.run(() => {
    child = scope();
    child.run(() => {
      defer(() => root[Symbol.asyncDispose]());
    });
  });
  await root[Symbol.asyncDispose]();
  await child[Symbol.asyncDispose]();
});
