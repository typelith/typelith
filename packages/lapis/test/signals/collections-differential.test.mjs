// @lith-internals
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tracked } from '../../dist/signals/tracked.js';
import { effect, batch, scope } from '../../dist/signals/index.js';
function prng(seed) { let x=seed; return n=>{x^=x<<13; x^=x>>>17; x^=x<<5; return (x>>>0)%n;}; }
const equal=(a,b)=>a===b || (Number.isNaN(a)&&Number.isNaN(b));

test('array differential: 4000 seeded operations, returns, record replay and exact dependency counts',()=>{
  const random=prng(0x51a1), actual=tracked.Array([1,2,3]); let plain=[1,2,3], replay=plain.slice();
  let records=0, immediate=0, slots=0, lengths=0, scans=0;
  const sub=actual.subscribe((self,change)=>{assert.equal(self,actual);if(!change){immediate++;return;}records++; replay.splice(change.index,change.removed.length,...change.added);});
  const root=scope(); root.run(()=>{
    effect(()=>{actual.at(2);slots++;}); effect(()=>{actual.length;lengths++;}); effect(()=>{actual.toArray();scans++;});
  });
  assert.equal(immediate,1);
  for(let step=0;step<4000;step++) {
    const old=plain.slice(), previous=[slots,lengths,scans,records];
    const value=random(9), index=random(plain.length+5)-2, op=random(13);
    let expected, result;
    switch(op) {
      case 0: expected=plain.push(value); result=actual.push(value); break;
      case 1: expected=plain.pop(); result=actual.pop(); break;
      case 2: expected=plain.shift(); result=actual.shift(); break;
      case 3: expected=plain.unshift(value); result=actual.unshift(value); break;
      case 4: { const n=random(4); expected=plain.splice(index,n,value); result=actual.splice(index,n,value); break; }
      case 5: expected=plain.splice(index); result=actual.splice(index); break;
      case 6: expected=plain.reverse(); assert.equal(actual.reverse(),actual); result=actual.toArray(); break;
      case 7: expected=plain.sort((a,b)=>a-b); assert.equal(actual.sort((a,b)=>a-b),actual); result=actual.toArray(); break;
      case 8: { const end=random(plain.length+3); expected=plain.fill(value,index,end); assert.equal(actual.fill(value,index,end),actual); result=actual.toArray(); break; }
      case 9: { const i=random(plain.length+1); plain[i]=value; result=actual.set(i,value); break; }
      case 10: plain=[]; result=actual.clear(); break;
      case 11: plain=[value,random(8)]; result=actual.replace(plain); break;
      case 12: expected=plain.splice(index,undefined,value); result=actual.splice(index,undefined,value); break;
    }
    assert.deepEqual(result,expected,'return step '+step);
    assert.deepEqual(actual.toArray(),plain,'contents step '+step);
    assert.deepEqual(replay,plain,'replay step '+step);
    const changed=old.length!==plain.length || old.some((v,i)=>v!==plain[i]);
    assert.equal(slots,previous[0]+Number(old[2]!==plain[2]),'slot '+step);
    assert.equal(lengths,previous[1]+Number(old.length!==plain.length),'length '+step);
    assert.equal(scans,previous[2]+Number(changed),'scan '+step);
    assert.equal(records,previous[3]+Number(changed),'record '+step);
  }
  sub.unsubscribe(); root.dispose();
});

test('Map differential: 4000 seeded operations, SameValueZero, order, records and key/size/iteration tracking',()=>{
  const random=prng(0x4d4150), object={}, keys=[0,-0,NaN,undefined,'x','y',object];
  const actual=tracked.Map(), plain=new Map(), replay=new Map();
  let gets=0,has=0,sizes=0,scans=0,records=0;
  const root=scope(); root.run(()=>{
    effect(()=>{actual.get('x');gets++;});effect(()=>{actual.has('x');has++;});
    effect(()=>{actual.size;sizes++;});effect(()=>{Array.from(actual);scans++;});
  });
  const sub=actual.subscribe((self,c)=>{
    assert.equal(self,actual); if(!c)return; records++;
    for(const [k,v] of c.removed){assert.deepEqual(replay.get(k),v);if(!c.added.some(([ak])=>equal(k,ak)))replay.delete(k);}
    for(const [k,v] of c.added)replay.set(k,v);
  });
  for(let step=0;step<4000;step++) {
    const oldGet=plain.get('x'), oldHas=plain.has('x'), oldSize=plain.size;
    const before=[gets,has,sizes,scans,records], k=keys[random(keys.length)], v=random(8), op=random(8);
    let change=false;
    if(op<5) { change=!plain.has(k)||plain.get(k)!==v; plain.set(k,v); assert.equal(actual.set(k,v),actual); }
    else if(op<7) { change=plain.has(k); assert.equal(actual.delete(k),plain.delete(k)); }
    else { change=plain.size>0; assert.equal(actual.clear(),plain.clear()); }
    assert.deepEqual([...actual],[...plain]); assert.deepEqual([...replay],[...plain]);
    assert.equal(gets,before[0]+Number(oldGet!==plain.get('x')));
    assert.equal(has,before[1]+Number(oldHas!==plain.has('x')));
    assert.equal(sizes,before[2]+Number(oldSize!==plain.size));
    assert.equal(scans,before[3]+Number(change)); assert.equal(records,before[4]+Number(change));
  }
  sub.unsubscribe();root.dispose();
});

test('Set differential: 4000 seeded operations, order, records and exact key tracking',()=>{
  const random=prng(0x534554), object={}, keys=[0,-0,NaN,undefined,'x','y',object];
  const actual=tracked.Set(), plain=new Set(), replay=new Set();let has=0,sizes=0,scans=0,records=0;
  const root=scope();root.run(()=>{effect(()=>{actual.has('x');has++;});effect(()=>{actual.size;sizes++;});effect(()=>{[...actual];scans++;});});
  const sub=actual.subscribe((self,c)=>{assert.equal(self,actual);if(!c)return;records++;for(const k of c.removed){assert.equal(replay.delete(k),true);}for(const k of c.added)replay.add(k);});
  for(let step=0;step<4000;step++) {
    const oldHas=plain.has('x'),oldSize=plain.size,before=[has,sizes,scans,records];
    const k=keys[random(keys.length)],op=random(8);let change=false;
    if(op<5){change=!plain.has(k);plain.add(k);assert.equal(actual.add(k),actual);}
    else if(op<7){change=plain.has(k);assert.equal(actual.delete(k),plain.delete(k));}
    else{change=plain.size>0;assert.equal(actual.clear(),plain.clear());}
    assert.deepEqual([...actual],[...plain]);assert.deepEqual([...replay],[...plain]);
    assert.equal(has,before[0]+Number(oldHas!==plain.has('x')));assert.equal(sizes,before[1]+Number(oldSize!==plain.size));
    assert.equal(scans,before[2]+Number(change));assert.equal(records,before[3]+Number(change));
  }
  sub.unsubscribe();root.dispose();
});
