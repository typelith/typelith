// @lith-internals
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batch, signal, computed, effect, scope, Scope, defer, untracked } from '../../dist/signals/index.js';
import { bindingEffect } from '../../dist/signals/core.js';

test('disposing a computed chain visits its dependencies only linearly',()=>{
  const source=signal(1), chain=[source];
  for(let i=0;i<200;i++){
    const previous=chain.at(-1);
    chain.push(computed(()=>previous.value+1));
  }
  const watch=effect(()=>chain.at(-1).value);
  let reads=0;
  for(const node of chain){
    const deps=node.deps;
    Object.defineProperty(node,'deps',{get(){reads++;return deps;}});
  }
  watch.dispose();
  assert.equal(source.subs,undefined);
  assert.ok(reads<=chain.length*3,'dependency visits: '+reads);
});

test('reverse registration order interleaves scopes effects defers', () => {
  const log=[], s=signal(0), root=scope();
  root.run(()=>{
    defer(()=>log.push('root first'));
    effect(()=>{
      s.value; defer(()=>log.push('effect first'));
      const child=scope(); child.run(()=>defer(()=>log.push('child scope')));
      defer({[Symbol.dispose](){log.push('disposable');}});
      effect(()=>defer(()=>log.push('child effect')));
      defer(()=>log.push('effect last'));
    });
    defer(()=>log.push('root last'));
  });
  s.value++;
  assert.deepEqual(log,['effect last','child effect','disposable','child scope','effect first']);
  log.length=0; root.dispose();
  assert.deepEqual(log,['root last','effect last','child effect','disposable','child scope','effect first','root first']);
  root.dispose(); assert.equal(log.length,7);
});
test('current scope is restored; ownership survives untracked', () => {
  assert.equal(Scope.current(),undefined);
  const root=scope(), log=[];
  assert.equal(root.run(()=>{assert.equal(Scope.current(),root); return 3;}),3);
  root.run(()=>effect(()=>{assert.equal(Scope.current(),root); untracked(()=>defer(()=>log.push('clean')));}));
  assert.equal(Scope.current(),undefined);
  assert.throws(()=>root.run(()=>{throw Error('x');}),/x/); assert.equal(Scope.current(),undefined);
  root[Symbol.dispose](); assert.deepEqual(log,['clean']);
  assert.throws(()=>root.run(()=>0),/disposed scope/);
  assert.throws(()=>defer(()=>{}),/defer requires an active owner/);
});
test('cleanup errors complete disposal and are routed', async () => {
  const root=scope(), log=[];
  root.run(()=>{defer(()=>log.push('first')); defer(()=>{throw Error('cleanup');}); defer(()=>log.push('last'));});
  root.dispose(); assert.deepEqual(log,['last','first']);
  await assert.rejects(root[Symbol.asyncDispose](),/cleanup/);
  const caught=[], other=scope({onError:e=>caught.push(e.message)});
  other.run(()=>defer(()=>{throw Error('owned');})); other.dispose(); assert.deepEqual(caught,['owned']);
});
test('manual child disposal and queued disposed effects never rerun', () => {
  const root=scope(), s=signal(0), log=[]; let child;
  root.run(()=>{effect(()=>{if(s.value) child.dispose();}); child=effect(()=>log.push(s.value));});
  s.value=1; assert.deepEqual(log,[0]); child[Symbol.dispose](); root.dispose();
});
test('cleanup can dispose its own effect before rerun', () => {
  const s=signal(0); let e; let runs=0;
  e=effect(()=>{s.value; runs++; defer(()=>e.dispose());}); s.value=1;
  assert.equal(runs,1);
});

 test('public parent is the nearest scope through effects and reruns', () => {
  const root = scope(), tick = signal(0), seen = [];
  assert.equal(root.parent, undefined);
  root.run(() => effect(() => {
    tick.value;
    const child = scope();
    assert.equal(child.parent, root);
    child.run(() => effect(() => {
      const grandchild = scope();
      assert.equal(grandchild.parent, child);
      assert.equal(grandchild.parent.parent, root);
      seen.push(grandchild);
    }));
  }));
  tick.value++;
  assert.equal(seen.length, 2);
  root.dispose();
  assert.equal(seen[1].parent.parent, root);
});


test('computed refresh retains its creation scope and restores the caller on failure', () => {
  const root=scope(), other=scope(), source=signal(0), seen=[];
  let value;
  root.run(()=>{
    value=computed(()=>{seen.push(Scope.current()); if(source.value===2)throw Error('failed'); return source.value;});
    effect(()=>value.value);
  });
  other.run(()=>{source.value=1;assert.equal(Scope.current(),other);});
  assert.deepEqual(seen,[root,root]);
  other.run(()=>{assert.throws(()=>{source.value=2},/failed/);assert.equal(Scope.current(),other);});
  source.value=3;assert.equal(value.value,3);assert.equal(Scope.current(),undefined);
  root.dispose();other.dispose();
});

test('what throws in its first run is not left behind: nobody has a handle to stop it', () => {
  for (const make of [fn=>effect(fn), fn=>bindingEffect(fn)]) for (const owner of [undefined, scope()]) {
    const source=signal(0); let runs=0, cleaned=0, broken=true;
    const start=()=>make(()=>{source.value;runs++;defer(()=>cleaned++);if(broken)throw Error('first');});
    assert.throws(()=>owner?owner.run(start):start(),/first/);
    assert.deepEqual([runs,cleaned],[1,1]);
    broken=false;source.value=1;owner?.dispose();
    assert.deepEqual([runs,cleaned],[1,1]);
  }
  const batched=signal(0),initial=[];
  assert.throws(()=>batch(()=>batched.subscribe(value=>{initial.push(value);throw Error('first');})),/first/);
  batched.value=1;assert.deepEqual(initial,[0]);
  const source=signal(0),seen=[];
  assert.throws(()=>source.subscribe(value=>{seen.push(value);if(value===0)throw Error('first');}),/first/);
  source.value=1;assert.deepEqual(seen,[0]);
  // once the caller has it, a failed run is followed by the next one
  const later=source.subscribe(value=>{seen.push(value);if(value===2)throw Error('later');});
  assert.throws(()=>{source.value=2;},/later/);source.value=3;assert.deepEqual(seen,[0,1,2,3]);later.unsubscribe();
});

test('what is disposed early leaves its parent; the parent still waits for a cleanup that runs', async () => {
  const root=scope(), count=()=>{let n=0;for(let entry=root.registrations;entry;entry=entry.previous)n++;return n;};
  const source=signal(0);
  for(let i=0;i<50;i++) {
    root.run(()=>effect(()=>{source.value;})).dispose();
    root.run(()=>source.subscribe(()=>{})).unsubscribe();
    root.run(()=>scope()).dispose();
    const child=root.run(()=>scope());child.run(()=>defer(()=>Promise.resolve()));await child[Symbol.asyncDispose]();
  }
  assert.equal(count(),0);
  let finish;const slow=root.run(()=>scope());slow.run(()=>defer(()=>new Promise(done=>{finish=done;})));slow.dispose();
  assert.equal(count(),1);
  let ended=false;const all=root[Symbol.asyncDispose]().then(()=>{ended=true;});
  await Promise.resolve();assert.equal(ended,false);finish();await all;
});

test('a computed that nothing reads is not kept by its sources, and is still computed only when they changed', () => {
  const count=node=>{let n=0;for(let link=node.subs;link;link=link.nextSub)n++;return n;};
  const source=signal(0),other=signal(0);
  for(let i=0;i<50;i++) {
    const row=scope();
    row.run(()=>{const own=computed(()=>source.value+i),next=computed(()=>own.value+1);effect(()=>{next.value;});next.peek();});
    row.dispose();
    computed(()=>source.value+i).peek();
  }
  assert.equal(count(source),0);
  const log=[],sum=computed(previous=>{log.push(previous);return source.value+other.value;}),half=computed(()=>Math.floor(sum.value/2),{equals:(a,b)=>a===b});
  assert.equal(half.peek(),0);half.peek();assert.deepEqual(log,[undefined]);
  source.value=1;assert.deepEqual(log,[undefined]);assert.equal(half.peek(),0);assert.deepEqual(log,[undefined,0]);
  signal(0).value=1;half.peek();assert.equal(log.length,2,'an unrelated write');
  const seen=[],watch=effect(()=>{seen.push(half.value);});
  assert.equal(log.length,2,'a first reader takes the value it has');assert.equal(count(source),1);
  source.value=4;assert.deepEqual(seen,[0,2]);source.value=5;assert.deepEqual(seen,[0,2]);
  watch.dispose();assert.equal(count(source)+count(other),0);
  source.value=9;assert.equal(half.peek(),4);assert.equal(half.peek(),4);assert.equal(log.length,5);
  const again=effect(()=>{seen.push(half.value);});source.value=20;assert.deepEqual(seen,[0,2,4,10]);again.dispose();
});

test('an effect that disposes itself links nothing more, and what it registers afterwards still runs', () => {
  const stop = signal(false), other = signal(0); let cleaned = 0;
  const e = effect(() => { if (stop.value) { e.dispose(); other.value; defer(() => cleaned++); } });
  stop.value = true;
  assert.equal(cleaned, 1);
});

test('batch throws what its callback threw, not what an effect threw on the way out', () => {
  const a = signal(0); effect(() => { if (a.value) throw new Error('effect'); });
  const reported = [], { error } = console; console.error = e => reported.push(e.message);
  try { assert.throws(() => batch(() => { a.value = 1; throw new Error('callback'); }), /callback/); }
  finally { console.error = error; }
  assert.deepEqual(reported, ['effect']);
});
