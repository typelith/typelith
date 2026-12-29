// @lith-internals
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tracked} from '../../dist/signals/tracked.js';
import {effect, batch, computed, scope, signal} from '../../dist/signals/index.js';
import {TrackedArray, TrackedMap, TrackedSet} from '../../dist/signals/collections.js';

test('retiring a key preserves the cached value and a later reader joins its live slot',()=>{
  const map=tracked.Map([['x',1]]), sum=computed(prev=>(prev??0)+map.get('x'));
  assert.deepEqual([sum.peek(),sum.peek()],[1,1]);
  map.set('other',42);
  assert.equal(sum.peek(),1);
  assert.equal(map.valuesByKey.size,0);
  const first=effect(()=>map.get('x')), seen=[], second=effect(()=>seen.push(sum.value));
  first.dispose();
  map.set('x',2);
  assert.deepEqual(seen,[1,3]);
  second.dispose();
  assert.equal(map.valuesByKey.size,0);
  map.set('x',3);
  assert.equal(sum.peek(),6);
});

test('Array read APIs mirror Array, callbacks receive self and thisArg',()=>{
  const plain=[1,2,3,2], a=tracked.Array(plain), ctx={threshold:2};
  for(const i of [-Infinity,-20,-4,-1,-0,0,2,4,NaN,Infinity,1.8]) assert.equal(a.at(i),plain.at(i));
  assert.equal(a.at(2),3);
  for(const from of [undefined,-20,-2,0,2,20]) {
    assert.equal(a.indexOf(2,from),plain.indexOf(2,from)); assert.equal(a.includes(3,from),plain.includes(3,from));
  }
  const predicate=function(v,i,self){assert.equal(self,a);assert.equal(this,ctx);return v>this.threshold;};
  assert.equal(a.find(predicate,ctx),3); assert.equal(a.findIndex(predicate,ctx),2); assert.equal(a.findLast(predicate,ctx),3);
  assert.equal(a.some(predicate,ctx),true); assert.equal(a.every(predicate,ctx),false);
  const seen=[]; a.forEach(function(v,i,self){assert.equal(self,a);assert.equal(this,ctx);seen.push([v,i]);},ctx);
  assert.deepEqual(seen,plain.map((v,i)=>[v,i]));
  assert.deepEqual(a.map(function(v,i,self){assert.equal(self,a);return v+this.threshold;},ctx),[3,4,5,4]);
  assert.deepEqual(a.filter(predicate,ctx),[3]);
  assert.equal(a.reduce((p,v,i,self)=>{assert.equal(self,a);return p+v;}),8);
  assert.equal(a.reduce((p,v,i,self)=>{assert.equal(self,a);return p+v;},10),18);
  assert.equal(a.reduce(()=>undefined,undefined),undefined);
  assert.throws(()=>tracked.Array().reduce((a,b)=>a+b),TypeError);
  assert.deepEqual(a.slice(-3,-1),plain.slice(-3,-1)); assert.equal(a.join(),plain.join()); assert.equal(a.join('|'),plain.join('|'));
  assert.deepEqual(a.toSorted(),plain.toSorted()); assert.deepEqual(a.toSorted((a,b)=>b-a),plain.toSorted((a,b)=>b-a));
  assert.deepEqual(a.toReversed(),plain.toReversed());
  assert.deepEqual([...a],plain);assert.deepEqual([...a.values()],plain);assert.deepEqual([...a.keys()],[0,1,2,3]);assert.deepEqual([...a.entries()],[...plain.entries()]);
  assert.deepEqual(a.toJSON(),plain);assert.equal(JSON.stringify(a),JSON.stringify(plain));
  plain[0]=9;assert.equal(a.at(0),1);const copy=a.toArray();copy[0]=8;assert.equal(a.at(0),1);
  a.sort();assert.deepEqual(a.toArray(),[1,2,2,3]);a.fill(5);assert.deepEqual(a.toArray(),[5,5,5,5]);
  for(const i of [-1,1.5,Infinity,NaN,5])assert.throws(()=>a.set(i,0),RangeError);
  const nan=tracked.Array([NaN]);assert.equal(nan.includes(NaN),true);assert.equal(nan.indexOf(NaN),-1);
});
test('Array iterators and callback mutations are live, like Array',()=>{
  const a=tracked.Array([1,2]), it=a.values();assert.equal(it.next().value,1);a.push(3);assert.equal(it.next().value,2);assert.equal(it.next().value,3);
  const seen=[];a.forEach((v,i,self)=>{seen.push(v);if(i===0)self.set(1,7);});assert.deepEqual(seen,[1,7,3]);
  const b=tracked.Array([1]);b.replace(b);assert.deepEqual(b.toArray(),[1]);
});
test('scanning methods track structure; slots and negative indices are fine grained',()=>{
  const a=tracked.Array([1,2]), root=scope();
  const reads=[a=>[...a],a=>a.indexOf(3),a=>a.includes(3),a=>a.find(x=>x===3),a=>a.findIndex(x=>x===3),a=>a.findLast(x=>x===3),a=>a.some(x=>x===3),a=>a.every(x=>x<3),a=>a.forEach(()=>{}),a=>a.map(x=>x),a=>a.filter(x=>x),a=>a.reduce((a,b)=>a+b,0),a=>a.slice(),a=>a.join(),a=>a.toSorted(),a=>a.toReversed(),a=>a.toArray(),a=>a.toJSON()];
  const counts=reads.map(()=>0);let missing=0,last=0;
  root.run(()=>{reads.forEach((read,i)=>effect(()=>{read(a);counts[i]++;}));effect(()=>{a.at(4);missing++;});effect(()=>{a.at(-1);last++;});});
  a.set(0,3);assert.ok(counts.every(n=>n===2));assert.equal(missing,1);assert.equal(last,1);
  a.push(4);assert.equal(last,2);a.push(5,6);assert.equal(missing,2);assert.equal(last,3);
  a.clear();assert.equal(missing,3);assert.equal(last,4);root.dispose();
});
test('Map/Set copy inputs, Map/Set APIs, thisArg, live iteration, NaN and zero keys',()=>{
  const input=new Map([['a',1],['b',2]]), m=tracked.Map(input);input.set('a',9);assert.equal(m.get('a'),1);
  assert.equal(m.get('a'),1);assert.equal(m.has('b'),true);assert.equal(m.has('b'),true);
  assert.deepEqual([...m.keys()],['a','b']);assert.deepEqual([...m.values()],[1,2]);assert.deepEqual([...m.entries()],[['a',1],['b',2]]);
  const ctx={}, seen=[];
  m.forEach(function(v,k,self){assert.equal(this,ctx);assert.equal(self,m);seen.push([k,v]);if(k==='a')self.set('c',3);},ctx);
  assert.deepEqual(seen,[['a',1],['b',2],['c',3]]);assert.equal(Object.prototype.toString.call(m),'[object Map]');
  const inputSet=new Set([1,2]),s=tracked.Set(inputSet);inputSet.add(3);assert.equal(s.has(3),false);assert.equal(s.has(3),false);
  assert.deepEqual([...s.keys()],[1,2]);assert.deepEqual([...s.values()],[1,2]);assert.deepEqual([...s.entries()],[[1,1],[2,2]]);
  const vals=[];s.forEach(function(v,k,self){assert.equal(v,k);assert.equal(self,s);assert.equal(this,ctx);vals.push(v);if(v===1)self.add(3);},ctx);
  assert.deepEqual(vals,[1,2,3]);assert.equal(Object.prototype.toString.call(s),'[object Set]');
  const nan=tracked.Map([[NaN,0],[-0,0]]);assert.equal(nan.has(NaN),true);assert.equal(nan.get(0),0);assert.ok(Object.is([...nan.keys()][1],0));
  const set=tracked.Set([NaN,-0]);set.add(NaN);set.add(0);assert.equal(set.size,2);
});
test('every mutation is batched; changes are delivered individually in order',()=>{
  for(const type of ['Array','Map','Set']) {
    const c=tracked[type](), changes=[], root=scope();let n=0;
    const sub=c.subscribe((self,change)=>{assert.equal(self,c);changes.push(change);});
    root.run(()=>effect(()=>{[...c];n++;}));
    batch(()=>{
      if(type==='Array'){c.push(1);c.set(0,2);c.push(3);}
      if(type==='Map'){c.set('x',1);c.set('x',2);c.set('y',3);}
      if(type==='Set'){c.add(1);c.delete(1);c.add(2);}
      assert.equal(changes.length,1);assert.equal(n,1);
    });
    assert.equal(changes.length,4);assert.equal(n,2);assert.equal(changes[0],undefined);
    if(type==='Array')assert.deepEqual(changes.slice(1),[{index:0,removed:[],added:[1]},{index:0,removed:[1],added:[2]},{index:1,removed:[],added:[3]}]);
    if(type==='Map')assert.deepEqual(changes.slice(1),[{removed:[],added:[['x',1]]},{removed:[['x',1]],added:[['x',2]]},{removed:[],added:[['y',3]]}]);
    if(type==='Set')assert.deepEqual(changes.slice(1),[{removed:[],added:[1]},{removed:[1],added:[]},{removed:[],added:[2]}]);
    sub[Symbol.dispose]();sub.unsubscribe();root.dispose();
  }
});
test('collection subscriptions: owner cleanup, extra args, unsubscribe mid batch, errors and reentrant writes',()=>{
  const a=tracked.Array(), log=[], root=scope(), other=signal(0);let parentRuns=0;
  root.run(()=>effect(()=>{parentRuns++;a.subscribe((self,c)=>{other.value;if(c)log.push(c.added[0]);},()=>{throw Error('ignored');});}));
  other.value++;assert.equal(parentRuns,1);a.push(1);assert.deepEqual(log,[1]);root.dispose();a.push(2);assert.deepEqual(log,[1]);
  const b=tracked.Array();const stop=b.subscribe(()=>{});batch(()=>{b.push(1);stop.unsubscribe();});
  assert.throws(()=>b.subscribe(()=>{throw Error('initial');}),/initial/);b.push(2);
  const seen=[];const s1=b.subscribe((self,c)=>{if(c)throw Error('event');});const s2=b.subscribe((self,c)=>{if(c)seen.push(c.added[0]);});
  assert.throws(()=>b.push(3),/event/);assert.deepEqual(seen,[3]);s1.unsubscribe();b.push(4);assert.deepEqual(seen,[3,4]);s2.unsubscribe();
  const c=tracked.Set(), events=[];
  const sub=c.subscribe((self,change)=>{if(change){events.push(change.added[0]);if(self.size===1)self.add(2);}});
  c.add(1);assert.deepEqual(events,[1,2]);sub.unsubscribe();
});
test('no change is silent, whole replacement records, absent get versus membership',()=>{
  const a=tracked.Array([1,2]),records=[];const sub=a.subscribe((self,c)=>{if(c)records.push(c);});
  a.set(0,1);a.replace([1,2]);a.sort();a.splice(0,0);a.push();assert.equal(records.length,0);
  a.reverse();a.fill(3);a.replace([8]);assert.deepEqual(records,[{index:0,removed:[1,2],added:[2,1]},{index:0,removed:[2,1],added:[3,3]},{index:0,removed:[3,3],added:[8]}]);sub.unsubscribe();
  const m=tracked.Map();let gets=0,has=0;const e=effect(()=>{m.get('x');gets++;});const h=effect(()=>{m.has('x');has++;});
  m.set('x',undefined);assert.equal(gets,1);assert.equal(has,2);m.delete('x');assert.equal(gets,1);assert.equal(has,3);e.dispose();h.dispose();
});

test('tracked factories use the shared collection classes and standard tags', async () => {
  const { TrackedMap, TrackedSet } = await import('../../dist/signals/collections.js');
  const map = tracked.Map([['key', 1]]), set = tracked.Set([1]);
  assert.equal(map.constructor, TrackedMap);
  assert.equal(set.constructor, TrackedSet);
  assert.equal(Object.prototype.toString.call(map), '[object Map]');
  assert.equal(Object.prototype.toString.call(set), '[object Set]');
  const receiver = { seen: [] };
  map.forEach(function(value, key, self) { assert.equal(self, map); this.seen.push([key, value]); }, receiver);
  set.forEach(function(value, key, self) { assert.equal(self, set); this.seen.push([key, value]); }, receiver);
  assert.deepEqual(receiver.seen, [['key', 1], [1, 1]]);
});

test('Array optional arguments preserve omitted versus explicit undefined call shapes', () => {
  for (const args of [[1], [1, undefined], [1, undefined, 9], [1, 0, 9], [1, 2, 8, 9]]) {
    const plain = [1, 2, 3], trackedArray = tracked.Array(plain);
    assert.deepEqual(trackedArray.splice(...args), plain.splice(...args));
    assert.deepEqual(trackedArray.toArray(), plain);
  }
  for (const values of [[], [2], [2, 3]]) {
    const a = tracked.Array(values), calls = [], expectedCalls = [];
    const fn = (acc, value, index) => { calls.push([acc, value, index]); return (acc ?? 0) + value; };
    const expected = (acc, value, index) => { expectedCalls.push([acc, value, index]); return (acc ?? 0) + value; };
    assert.equal(a.reduce(fn, undefined), values.reduce(expected, undefined));
    assert.deepEqual(calls, expectedCalls);
    calls.length = expectedCalls.length = 0;
    if (values.length === 0) assert.throws(() => a.reduce(fn), TypeError);
    else {
      assert.equal(a.reduce(fn), values.reduce(expected));
      assert.deepEqual(calls, expectedCalls);
    }
  }
});

test('a key is remembered only while something reacts to it', () => {
  const set=new TrackedSet(),map=new TrackedMap(),list=new TrackedArray(Array.from({length:100},(_,i)=>i));
  const held=()=>[set.presence.size,map.presence.size,map.valuesByKey.size,list.slots.size];
  for(let i=0;i<100;i++){set.has({});map.has({});map.get({});list.at(i);}
  assert.deepEqual(held(),[0,0,0,0]);
  const log=[],watch=effect(()=>{log.push([set.has('a'),map.has('a'),map.get('a'),list.at(2)]);});
  assert.deepEqual(held(),[1,1,1,1]);
  set.add('a');map.set('a',1);list.set(2,'x');set.delete('a');set.add('a');
  assert.deepEqual(log.at(-1),[true,true,1,'x']);
  watch.dispose();assert.deepEqual(held(),[0,0,0,0]);
  // a computed that nothing reacts to follows the key all the same
  const has=computed(()=>set.has('b'));assert.equal(has.peek(),false);
  set.add('b');assert.equal(has.peek(),true);set.delete('b');assert.equal(has.peek(),false);
  for(let i=0;i<100;i++)computed(()=>map.get({})).peek();
  assert.deepEqual(held(),[0,0,0,0]);
  const seen=[],again=effect(()=>{seen.push(has.value);});set.add('b');set.clear();assert.deepEqual(seen,[false,true,false]);again.dispose();
  // a subscription that ended leaves its owner
  const owner=scope();owner.run(()=>{for(let i=0;i<10;i++)set.subscribe(()=>{}).unsubscribe();});assert.equal(owner.registrations,undefined);
});

test('collection subscribers halt infinite self-mutation loops while preserving large pre-queued batches', () => {
  // 1) A batch of 500 legitimate mutations is not mistaken for a loop.
  const big = tracked.Array(), delivered = [];
  const sub = big.subscribe((_, c) => { if (c) delivered.push(c.added[0]); });
  batch(() => { for (let i = 0; i < 500; i++) big.push(i); });
  assert.equal(delivered.length, 500);
  sub.unsubscribe();

  // 2) Self-mutating subscriber trips the 100-rerun fuse and auto-unsubscribes.
  const loop = tracked.Array();
  loop.subscribe((self, c) => { if (c) self.push(self.length); });
  assert.throws(() => loop.push(0), /exceeded 100 reruns/);
  const after = loop.length;
  loop.push(999);
  assert.equal(loop.length, after + 1);
});
