// @lith-internals
// A3: no App.finishExits. Test hosts animate instantly by default, settle() drains pending work, motion 'clock' + advance(ms)
// drive a virtual clock; App is (Async)Disposable; Show / For / exit report when an exit has finished.
import test from 'node:test';import assert from 'node:assert/strict';
import {View,Text,Show,For,Await,exit} from '../../dist/index.js';
import {animate} from '../../dist/motion.js';
import {renderTest} from '../../dist/testing.js';
import {signal,defer} from '../../dist/signals/index.js';
import { expression } from '../../dist/runtime/runtime.js';
const latch=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const later=(fn,turns=30)=>{let chain=Promise.resolve();for(let i=0;i<turns;i++)chain=chain.then(()=>{});chain.then(fn);};
const fade={animate:{opacity:1},exit:{opacity:0},initial:{opacity:0},transition:{duration:.2,ease:'linear'}};

test('App and TestApp have no finishExits; TestApp has settle / advance and both dispose protocols',()=>{
 const t=renderTest(()=>View({}));
 assert.equal('finishExits' in t,false);
 for(const name of ['settle','advance','refresh','dispose'])assert.equal(typeof t[name],'function',name);
 assert.equal(typeof t[Symbol.dispose],'function');assert.equal(typeof t[Symbol.asyncDispose],'function');
 t.dispose();
});

test("default motion 'instant': animations jump to their targets and exit animations finish synchronously",()=>{
 const open=signal(true);
 const t=renderTest(()=>Show({get when(){return open.value;},children:()=>View({id:'m',use:animate(fade)})}));
 const node=t.find(View,{id:'m'}).element;
 assert.equal(node.styles.opacity,1,'no frames needed');
 open.value=false;
 assert.equal(node.styles.opacity,0);assert.equal(node.parent,null,'removed in the same turn');
 t.dispose();
});

test("motion 'clock': advance(ms) moves the virtual clock; settle() runs pending animations to the end",async()=>{
 const open=signal(true);
 const t=renderTest(()=>Show({get when(){return open.value;},children:()=>View({id:'m',use:animate(fade)})}),{motion:'clock'});
 const node=t.find(View,{id:'m'}).element;
 assert.equal(node.styles.opacity,0);
 t.advance(16);t.advance(100);assert.ok(node.styles.opacity>0&&node.styles.opacity<1,String(node.styles.opacity));
 t.advance(200);assert.equal(node.styles.opacity,1);
 open.value=false;t.advance(16);t.advance(100);assert.ok(node.styles.opacity>0&&node.styles.opacity<1);assert.notEqual(node.parent,null);
 await t.settle();
 assert.equal(node.styles.opacity,0);assert.equal(node.parent,null);
 t.dispose();
});

test('settle() waits for Await sources, wait-mode successors and async exits, then reports failures',async()=>{
 const source=latch(),value=signal(1);
 const t=renderTest(()=>View({children:[
  Await({of:source.promise,pending:Text({children:'loading'}),children:v=>Text({children:expression(()=>v.value)})}),
  Show({get when(){return value.value;},exitMode:'wait',keyed:true,children:n=>View({id:'v'+n.value,use:exit(()=>new Promise(r=>later(r)))})}),
 ]}));
 later(()=>source.resolve('ready'));value.value=2;
 await t.settle();
 assert.deepEqual(t.findAll(Text).map(n=>n.text),['ready']);assert.equal(t.findAll(View,{id:'v2'}).length,1);
 const bad=signal(true);
 const u=renderTest(()=>Show({get when(){return bad.value;},children:View({use:exit(()=>Promise.reject(new Error('exit failed')))})}));
 bad.value=false;await assert.rejects(u.settle(),/exit failed/);
 await u.settle();
 t.dispose();u.dispose();
});

test('Show / For onExited and exit onDone run once the exit has finished',async()=>{
 const open=signal(true),items=signal(['a','b']),log=[],gate=latch();
 const t=renderTest(()=>View({children:[
  Show({get when(){return open.value;},onExited:()=>log.push('show'),children:()=>View({use:exit(()=>gate.promise,{onDone:()=>log.push('exit done')})})}),
  For({get each(){return items.value;},onExited:item=>log.push('row '+item),children:item=>View({id:item})}),
 ]}));
 items.value=['b'];assert.deepEqual(log,['row a'],'a row without async exits leaves at once');
 open.value=false;assert.deepEqual(log,['row a']);
 gate.resolve();await t.settle();
 assert.deepEqual(log,['row a','exit done','show']);
 t.dispose();
});

test('dispose() tears down synchronously without exit animations; asyncDispose waits for async cleanup and reports it',async()=>{
 const exits=[],gate=latch();let cleaned=false;
 const t=renderTest(()=>{defer(()=>gate.promise.then(()=>{cleaned=true;}));return View({id:'v',use:exit(()=>{exits.push('exit');return new Promise(()=>{});})});});
 const node=t.find(View).element;
 const done=t[Symbol.asyncDispose]();
 assert.equal(node.parent,null,'nodes leave synchronously');assert.deepEqual(exits,[],'no exit animation on dispose');
 let finished=false;done.then(()=>{finished=true;});
 for(let i=0;i<20;i++)await Promise.resolve();assert.equal(finished,false,'waits for the async defer');
 gate.resolve();await done;assert.equal(cleaned,true);
 const u=renderTest(()=>{defer(()=>Promise.reject(new Error('cleanup failed')));return View({});});
 await assert.rejects(u[Symbol.asyncDispose](),/cleanup failed/);
});

test('dispose() reports a cleanup that failed', async () => {
  const reported = [], { error } = console; console.error = e => reported.push(String(e));
  try {
    const t = renderTest(() => { defer(() => { throw new Error('cleanup failed'); }); return View({}); });
    t.dispose();
    for (let i = 0; i < 8; i++) await Promise.resolve();
  } finally { console.error = error; }
  assert.equal(reported.length, 1);
});
