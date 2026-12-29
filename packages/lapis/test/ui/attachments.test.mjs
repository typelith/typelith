// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { View, Text, Image, Icon, Input, TextArea, Scroll, exit, Show, For, ref } from '../../dist/index.js';
import {jsx} from '../../dist/jsx-runtime.js';
import {renderTest} from '../../dist/testing.js';
import {Scope,signal,effect,defer} from '../../dist/signals/index.js';
test('disposing a link in its click handler cancels the remaining activation listener',()=>{
 const log=[];
 const t=renderTest(()=>jsx('link',{href:'/gone',onClick:()=>{log.push('click');t.dispose();}}),
  {links:{activate:href=>log.push(href)}});
 t.find('link').click();
 assert.deepEqual(log,['click']);
});

test('a later listener removed and re-added during dispatch waits for the next event',()=>{
 const log=[],later=()=>log.push('later');
 let first=true;
 const t=renderTest(()=>View({id:'parent',children:View({id:'child',use:el=>{
  el.addEventListener('click',()=>{
   if(!first)return;
   first=false;
   el.removeEventListener('click',later);
   el.addEventListener('click',later);
  });
  el.addEventListener('click',later);
 }})}));
 const child=t.find(View,{id:'child'});
 child.click();assert.deepEqual(log,[]);
 child.click();assert.deepEqual(log,['later']);
 t.dispose();
});
test('capitalized elements remain ordinary components without compiler optimization',()=>{
 const t=renderTest(()=>[View({}),Text({children:'a'}),Image({}),Icon({name:'search'}),Input({}),TextArea({}),Scroll({})]);
 for(const kind of ['view','text','image','icon','input','textarea','scroll'])assert.equal(t.findAll(kind).length,1);
 t.dispose();
});
test('a callback ref owns effects and cleanup on first render, before use and autofocus',()=>{
 const tick=signal(0),log=[];
 let t;
 assert.doesNotThrow(()=>{
  t=renderTest(()=>Input({
   ref:el=>{
    defer(()=>log.push('cleanup'));
    effect(()=>log.push(tick.value));
   },
   use:()=>log.push('use'),autofocus:true,onFocus:()=>log.push('focus'),
  }));
 });
 tick.value++;
 assert.deepEqual(log,[0,'use','focus',1]);
 t.dispose();
 tick.value++;
 assert.deepEqual(log,[0,'use','focus',1,'cleanup']);
});
test('a keyed For row keeps its callback ref effect until the row leaves',()=>{
 const rows=signal([]),seen={a:[],b:[]},cleaned=[];
 const t=renderTest(()=>For({
  get each(){return rows.value;},by:id=>id,
  children:(item,index)=>View({ref:()=>{
   const id=item.peek();
   defer(()=>cleaned.push(id));
   effect(()=>seen[id].push(index.value));
  }}),
 }));
 rows.value=['a'];
 assert.deepEqual(seen.a,[0]);
 rows.value=['b','a'];
 assert.deepEqual(seen,{a:[0,1],b:[0]});
 assert.deepEqual(cleaned,[]);
 rows.value=['b'];
 assert.deepEqual(cleaned,['a']);
 t.dispose();
 assert.deepEqual(cleaned,['a','b']);
});
test('attachments have separate component-owned scopes, track expression only and clean up on replacement',async()=>{
 const version=signal(1),inside=signal(0),log=[],owners=[];let component;
 const t=renderTest(()=>{component=Scope.current();return View({get use(){const n=version.value;return [el=>{owners.push(Scope.current());log.push('a'+n);void inside.value;defer(()=>log.push('clean'+n));},el=>{log.push('b'+n);effect(()=>{void inside.value;});}];}});});
 assert.equal(owners[0].parent,component);inside.value++;assert.deepEqual(log,['a1','b1']);version.value=2;
 assert.deepEqual(log,['a1','b1','clean1','a2','b2']);assert.notEqual(owners[0],owners[1]);t.dispose();assert.equal(log.at(-1),'clean2');
});
test('use permits absence, single attachment, and exit registers asynchronous scope cleanup',async()=>{
 const use=signal(undefined),log=[];let finish;
 const t=renderTest(()=>View({get use(){return use.value;}}));
 use.value=exit(()=>{log.push('exit');return new Promise(resolve=>finish=resolve);});use.value=undefined;
 assert.deepEqual(log,['exit']);finish();t.dispose();await Promise.resolve();
});
test('use reconciles attachments incrementally by function identity without tearing down surviving attachments',()=>{
 const extra=signal(false),log=[];
 const stable=(_el)=>{log.push('mount:stable');defer(()=>log.push('clean:stable'));};
 const dynamic=(_el)=>{log.push('mount:dyn');defer(()=>log.push('clean:dyn'));};
 const t=renderTest(()=>View({get use(){return extra.value?[stable,dynamic]:[stable];}}));
 assert.deepEqual(log,['mount:stable']);
 extra.value=true;
 assert.deepEqual(log,['mount:stable','mount:dyn']);
 extra.value=false;
 assert.deepEqual(log,['mount:stable','mount:dyn','clean:dyn']);
 t.dispose();
 assert.deepEqual(log,['mount:stable','mount:dyn','clean:dyn','clean:stable']);
});
