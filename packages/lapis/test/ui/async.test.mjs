// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { signal, computed, defer } from '../../dist/signals/index.js';
import { Await, Suspense, Show, ErrorBoundary, Text, View, ref } from '../../dist/index.js';
import { renderTest } from '../../dist/testing.js';
import { expression } from '../../dist/runtime/runtime.js';
import { jsx } from '../../dist/jsx-runtime.js';
const tick = async () => { for(let i=0;i<12;i++) await Promise.resolve(); };
const task = () => { let resolve, reject; const promise = new Promise((a,b)=>{resolve=a;reject=b;}); return {promise,resolve,reject}; };
test('Await races, retained content, pending signal, catch and disposal', async () => {
 const a=task(), b=task(), source=signal(a.promise); let pending;
 const t=renderTest(()=>Await({get of(){return source.value},pending:Text({children:'loading'}),catch:e=>Text({children:String(e)}),children:(v,p)=>{pending=p;return Text({children:expression(()=>v.value)})}}));
 assert.equal(t.find('text').text,'loading'); source.value=b.promise; a.resolve('stale'); await tick(); assert.equal(t.find('text').text,'loading');
 b.resolve('ready'); await tick(); assert.equal(t.find('text').text,'ready'); assert.equal(pending.value,false);
 const c=task();source.value=c.promise;assert.equal(pending.value,true);assert.equal(t.find('text').text,'ready');c.reject('bad');await tick();assert.equal(t.find('text').text,'bad');
 const d=task();source.value=d.promise;t.dispose();d.resolve('late');await tick();assert.equal(t.findAll('text').length,0);
});
test('a source that was replaced or unmounted keeps nothing waiting; the shown one does',async()=>{
 const never=new Promise(()=>{});
 for(const pending of [()=>never,()=>computed.async(()=>never)]){
 const source=signal(pending()),shown=signal(true);
 const t=renderTest(()=>[Await({get of(){return source.value},children:v=>Text({children:expression(()=>v.value)})}),Show({get when(){return shown.value},children:()=>Await({of:pending(),children:()=>'x'})})]);
 let settled=false;const wait=t.settle().then(()=>{settled=true;});
 await tick();assert.equal(settled,false);
 source.value=Promise.resolve('new');await tick();assert.equal(t.find('text').text,'new');await tick();assert.equal(settled,false,'the other one is still shown');
 shown.value=false;await wait;
 source.value=pending();await t[Symbol.asyncDispose]();
 }
});
test('an Await error that nothing catches is reported, and fails settle() or the disposal',async t0=>{
 const report=t0.mock.method(console,'error',()=>{}),bad=()=>Promise.reject(Error('bad'));
 const broken=()=>Await({of:Promise.resolve(1),children:()=>{throw Error('build');}});
 for(const [fn,message] of [[()=>Await({of:bad(),children:()=>'ok'}),/bad/],[broken,/build/],
  [()=>Await({of:computed.async(bad),children:()=>'ok'}),/bad/],
  [()=>Await({of:computed.async(()=>Promise.resolve(1)),children:()=>{throw Error('build');}}),/build/]]){
  const t=renderTest(fn);await assert.rejects(t.settle(),message);await t.settle();await t[Symbol.asyncDispose]();
  const u=renderTest(fn);await tick();await assert.rejects(u[Symbol.asyncDispose](),message);
 }
 assert.equal(report.mock.callCount(),8);
 const t=renderTest(()=>[Await({of:bad(),catch:()=>'caught',children:()=>'ok'}),ErrorBoundary({fallback:e=>Text({children:e.message}),children:expression(broken)})]);
 await t.settle();assert.equal(t.find('text').text,'build');await t[Symbol.asyncDispose]();
 assert.equal(report.mock.callCount(),8);
});
test('Suspense skips a portal removed before the boundary reveals',async()=>{
 const {Portal}=await import('../../dist/index.js'),shown=signal(false),target=ref(),source=task();
 const t=renderTest(()=>[View({ref:target}),Suspense({fallback:'wait',children:[
   Await({of:source.promise,children:()=>Text({children:'ready'})}),
   Show({get when(){return shown.value},children:()=>Portal({target:target.value,children:'gone'})}),
 ]})]);
 assert.ok(target.value);
 shown.value=true;
 shown.value=false;
 await tick();
 const removed=new Set(t.log().filter(line=>line.startsWith('remove ')).map(line=>Number(line.split(' ')[1])));
 assert.ok(removed.size>0);
 const children=t.host.children.bind(t.host);
 t.host.children=id=>{assert.ok(!removed.has(id),'read removed staging container');return children(id);};
 source.resolve('done');
 await t.settle();
 assert.equal(t.find('text').text,'ready');
 t.dispose();
});
test('Suspense leaves no holder behind, revealed or not',async()=>{
 const {Portal}=await import('../../dist/index.js');const shown=signal(false),target=ref();
 const inside=source=>()=>Suspense({fallback:'wait',children:[Text({children:'a'}),Await({of:source(),children:v=>expression(()=>v.value)}),Portal({target:target.value,children:Text({children:'b'})})]});
 let source=()=>Promise.resolve('c');
 const t=renderTest(()=>[View({ref:target}),Show({get when(){return shown.value},children:()=>expression(inside(()=>source()))})]);
 const left=()=>{const ids=name=>t.log().filter(line=>line.startsWith(name+' ')).map(line=>Number(line.split(' ')[1])),gone=new Set(ids('remove'));return ids('createElement').filter(id=>!gone.has(id));};
 for(let i=0;i<5;i++){shown.value=true;await tick();assert.equal(t.findAll('text').length,2);shown.value=false;await t.settle();}
 source=()=>new Promise(()=>{});shown.value=true;await tick();shown.value=false;await t.settle();
 assert.deepEqual(left(),[target.value.id]);
 t.dispose();
});
test('Await resources refresh and errors route to ErrorBoundary',async()=>{
 const a=task(),b=task(),src=signal(a);const r=computed.async(()=>src.value.promise);
 const t=renderTest(()=>ErrorBoundary({fallback:e=>Text({children:String(e)}),children:Await({of:r,pending:Text({children:'pending'}),children:v=>Text({children:expression(()=>v.value)})})}));
 a.resolve('a');await tick();assert.equal(t.find('text').text,'a');src.value=b;assert.equal(t.find('text').text,'a');b.reject('failed');await tick();assert.equal(t.find('text').text,'failed');t.dispose();r.dispose();
});
test('a source made inside the tag is made once, and again when what it reads changes; the one it replaces is let go',async()=>{
 for(const kind of ['computed.async','promise']){
  const id=signal('a'),tasks=[],aborted=[];
  const load=abort=>{
   const mine=tasks.length,job=task();tasks.push(job);
   abort?.addEventListener('abort',()=>aborted.push(mine));
   return job.promise;
  };
  // Past the first few the source stays pending, so that a loop fails here and does not hang the run.
  const made=[];
  const of=()=>{made.push(id.value);return made.length>9?new Promise(()=>{}):kind==='promise'?load():computed.async(load);};
  const t=renderTest(()=>Await({get of(){return of();},pending:Text({children:'loading'}),children:v=>Text({children:expression(()=>v.value)})}));
  await tick();assert.deepEqual(made,['a'],kind);assert.equal(t.find('text').text,'loading');
  tasks[0].resolve('one');await tick();assert.deepEqual(made,['a'],kind);assert.equal(t.find('text').text,'one');
  id.value='b';await tick();assert.deepEqual(made,['a','b'],kind);assert.equal(t.find('text').text,'one');
  id.value='c';await tick();assert.deepEqual(made,['a','b','c'],kind);assert.equal(tasks.length,3);
  if(kind==='computed.async')assert.deepEqual(aborted,[1],'the replaced request is cancelled, not the finished one');
  tasks[2].resolve('three');await tick();assert.equal(t.find('text').text,'three');
  tasks[1].resolve('two');await tick();assert.equal(t.find('text').text,'three');
  await t.settle();id.value='d';await tick();await t[Symbol.asyncDispose]();
  if(kind==='computed.async')assert.deepEqual(aborted,[1,3]);
  assert.deepEqual(made,['a','b','c','d'],kind);
 }
});
test('Suspense builds once, counts owner descendants, defers refs and reveals once',async()=>{
 const a=task(),b=task(),c=task(),src=signal(b.promise),box=ref();let builds=0;
 const Child=()=>{builds++;return [Await({of:a.promise,children:v=>Text({ref:box,children:expression(()=>v.value)})}),Show({when:true,children:Await({get of(){return src.value},children:v=>Text({children:expression(()=>v.value)})})})]};
 const t=renderTest(()=>Suspense({fallback:Text({children:'fallback'}),children:jsx(Child,{})}));
 assert.equal(builds,1);a.resolve('a');await tick();assert.equal(box.value,undefined);assert.equal(t.find('text').text,'fallback');b.resolve('b');await tick();assert.deepEqual(t.findAll('text').map(n=>n.text),['a','b']);assert.ok(box.value);
 src.value=c.promise;assert.equal(t.findAll('text').length,2);c.resolve('c');await tick();assert.deepEqual(t.findAll('text').map(n=>n.text),['a','c']);assert.equal(builds,1);t.dispose();
});
test('Suspense explicit pending, nested boundaries, synchronous content and removal',async()=>{
 const a=task(),b=task(),visible=signal(true);
 const t=renderTest(()=>[Suspense({fallback:'unused',children:Text({children:'sync'})}),Suspense({fallback:'outer',children:Suspense({fallback:Text({children:'inner'}),children:Await({of:a.promise,children:v=>Text({children:expression(()=>v.value)})})})}),Show({get when(){return visible.value},children:Suspense({fallback:Text({children:'wait'}),children:Await({of:b.promise,children:v=>Text({children:expression(()=>v.value)})})})}),Suspense({fallback:'unused',children:Await({of:Promise.resolve('explicit'),pending:Text({children:'own'}),children:v=>Text({children:expression(()=>v.value)})})})]);
 assert.deepEqual(t.findAll('text').map(n=>n.text),['sync','inner','wait','own']);visible.value=false;b.resolve('gone');a.resolve('nested');await tick();assert.deepEqual(t.findAll('text').map(n=>n.text),['sync','nested','explicit']);await t.settle();t.dispose();
});
test('Suspense stages Portal children and starts their requests before revealing',async()=>{
 const {Portal}=await import('../../dist/index.js');const a=task(),b=task(),box=ref();
 const t=renderTest(()=>Suspense({fallback:Text({children:'waiting'}),children:[Await({of:a.promise,children:v=>Text({children:expression(()=>v.value)})}),Portal({children:Await({of:b.promise,children:v=>Text({children:expression(()=>v.value),ref:box})})})]}));
 b.resolve('portal');await tick();assert.equal(box.value,undefined);assert.equal(t.find('text').text,'waiting');a.resolve('main');await tick();assert.deepEqual(t.findAll('text').map(n=>n.text),['main','portal']);assert.ok(box.value);t.dispose();
});

test('Await: a reload after an error shows pending again', async () => {
  const of = signal(Promise.resolve('one'));
  const t = renderTest(() => Await({ get of() { return of.value; }, pending: Text({ children: 'loading' }),
    catch: () => Text({ children: 'failed' }), children: value => Text({ children: expression(() => value.value) }) }));
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  await settle(); of.value = Promise.reject(new Error('no')); await settle();
  assert.equal(t.find(Text).text, 'failed');
  of.value = new Promise(() => {}); await settle();
  assert.equal(t.find(Text).text, 'loading');
  t.dispose();
});
