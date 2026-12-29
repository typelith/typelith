// @lith-internals
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Show, Else, For, Switch, Match, ref, exit } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';import {jsx} from '../../dist/jsx-runtime.js';
import {expression} from '../../dist/runtime/runtime.js';
import {signal,effect,defer} from '../../dist/signals/index.js';
const latch=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,finish:()=>resolve()};};
test('exit freezes immediately, suppresses events/focus, keeps refs until removal',async()=>{
 const open=signal(true),tick=signal(0),box=ref(),gate=latch(),seen=[];let clicks=0;
 const t=renderTest(()=>Show({get when(){return open.value;},children:()=>{effect(()=>seen.push(tick.value));return Button({ref:box,onClick:()=>clicks++,use:exit(()=>gate.promise)});}}));
 const n=t.find('button');n.focus();open.value=false;tick.value++;assert.deepEqual(seen,[0]);assert.equal(box.value,n.element);assert.equal(t.findAll('button').length,0);
 n.click();n.focus();assert.equal(clicks,0);assert.equal(n.element.host.active,null);assert.ok(t.log().some(l=>l.startsWith('exit-start')));assert.ok(!t.log().includes('remove '+n.element.id));
 gate.finish();await t.settle();assert.equal(box.value,undefined);assert.ok(t.log().includes('remove '+n.element.id));t.dispose();
});
test('sync re-show cancels the exit, stale completion cannot clear the revived ref',async()=>{
 const open=signal(true),box=ref(),gate=latch();let made=0;
 const t=renderTest(()=>Show({get when(){return open.value;},children:()=>{made++;return View({ref:box,use:exit(()=>gate.promise)});}}));
 const old=box.value;open.value=false;open.value=true;const fresh=box.value;assert.equal(old,fresh);assert.equal(made,1);gate.finish();await t.settle();assert.equal(box.value,fresh);t.dispose();assert.equal(box.value,undefined);
});
test('wait inserts only the latest requested branch after the old branch exits',async()=>{
 const value=signal(1),gate=latch();const t=renderTest(()=>Show({keyed:true,get when(){return value.value;},exitMode:'wait',children:n=>View({id:String(n.value),use:exit(()=>gate.promise)})}));
 value.value=2;value.value=3;assert.equal(t.findAll('view').length,0);gate.finish();await t.settle();assert.equal(t.find('view').element.attributes.get('id'),'3');t.dispose();
});
test('nested removal waits for previously exiting children and all cleanup runs in parallel',async()=>{
 const outer=signal(true),inner=signal(true),a=latch(),b=latch(),started=[];let innerNode;
 const t=renderTest(()=>Show({get when(){return outer.value;},children:()=>{defer(()=>{started.push('outer');return b.promise;});return View({children:jsx(Show,{get when(){return inner.value;},children:()=>Button({ref:el=>innerNode=el,use:exit(()=>{started.push('inner');return a.promise;})})})});}}));
 inner.value=false;outer.value=false;assert.deepEqual(started,['inner','outer']);a.finish();await Promise.resolve();await Promise.resolve();assert.ok(!t.log().includes('remove '+innerNode.id));b.finish();await t.settle();assert.equal(t.log().filter(l=>l==='remove '+innerNode.id).length,1);t.dispose();
});
test('app disposal removes nodes immediately, even with pending exits; settle propagates cleanup failure',async()=>{
 const open=signal(true),gate=latch(),box=ref();const t=renderTest(()=>Show({get when(){return open.value;},children:View({ref:box,use:exit(()=>gate.promise)})}));
 open.value=false;t.dispose();assert.equal(box.value,undefined);gate.finish();await t.settle();t.dispose();
 const bad=signal(true);const failing=renderTest(()=>Show({get when(){return bad.value;},children:View({use:exit(()=>Promise.reject(Error('exit failed')))})}));bad.value=false;await assert.rejects(failing.settle(),/exit failed/);failing.dispose();
});
test('For keeps removed rows physically in place while retained rows move; popLayout logged',async()=>{
 const items=signal(['a','b']),gate=latch();const t=renderTest(()=>For({get each(){return items.value;},exitMode:'popLayout',children:item=>View({id:item,use:exit(()=>gate.promise)})}));
 const a=t.find('view',{id:'a'}).element,b=t.find('view',{id:'b'}).element;items.value=['b','c'];assert.equal(t.find('view',{id:'b'}).element,b);assert.equal(a.parent,0);assert.ok(t.log().some(l=>l==='exit-start '+a.id+' popLayout'));gate.finish();await t.settle();assert.equal(a.parent,null);t.dispose();
});
test('For wait delays new rows, keeps retained instances and skips stale requested rows',async()=>{
 const items=signal(['a','b']),gate=latch();const t=renderTest(()=>For({get each(){return items.value},exitMode:'wait',children:item=>View({id:item,use:exit(()=>gate.promise)})}));
 const b=t.find('view',{id:'b'}).element;items.value=['b','c'];items.value=['b','d'];assert.deepEqual(t.findAll('view').map(n=>n.element.attributes.get('id')),['b']);gate.finish();await t.settle();await Promise.resolve();assert.deepEqual(t.findAll('view').map(n=>n.element.attributes.get('id')),['b','d']);assert.equal(t.find('view',{id:'b'}).element,b);t.dispose();
});
test('For inside Show with Else participates in wait exits and settle includes delayed mounts',async()=>{
 const items=signal([]),gate=latch();const t=renderTest(()=>Show({get when(){return items.value.length},exitMode:'wait',children:[For({get each(){return items.value},children:item=>View({id:item})}),Else({children:Button({use:exit(()=>gate.promise)})})]}));
 items.value=['next'];assert.equal(t.findAll('view').length,0);gate.finish();await t.settle();assert.equal(t.find('view').element.attributes.get('id'),'next');t.dispose();
});
test('settle reports cleanup rejection even after its nodes have been removed',async()=>{
 const visible=signal(true);const t=renderTest(()=>Show({get when(){return visible.value},children:View({use:exit(()=>Promise.reject(Error('late')))} )}));
 visible.value=false;for(let i=0;i<12;i++)await Promise.resolve();await assert.rejects(t.settle(),/late/);t.dispose();
});
test('nested failure still waits for other cleanup before physical removal',async()=>{
 const outer=signal(true),inner=signal(true),gate=latch(),box=ref();
 const t=renderTest(()=>Show({get when(){return outer.value},children:()=>{defer(()=>gate.promise);return View({ref:box,children:Show({get when(){return inner.value},children:Button({use:exit(()=>Promise.reject(Error('inner failed')))})})});}}));
 inner.value=false;outer.value=false;for(let i=0;i<12;i++)await Promise.resolve();assert.ok(box.value);gate.finish();await assert.rejects(t.settle(),/Exit cleanup failed|inner failed/);assert.equal(box.value,undefined);t.dispose();
});
test('wait mounts its successor after rejected cleanup and reports the failure',async()=>{
 const value=signal(1);const t=renderTest(()=>Show({keyed:true,get when(){return value.value},exitMode:'wait',children:n=>View({id:String(n.value),use:n.value===1?exit(()=>Promise.reject(Error('failed'))):undefined})}));
 value.value=2;await assert.rejects(t.settle(),/failed/);assert.equal(t.find(View).element.attributes.get('id'),'2');t.dispose();
});
test('disposing a wait transition never builds its pending successor',async()=>{
 const value=signal(1),gate=latch();const t=renderTest(()=>Show({keyed:true,get when(){return value.value},exitMode:'wait',children:n=>View({id:String(n.value),use:exit(()=>gate.promise)})}));
 value.value=2;t.dispose();gate.finish();await t.settle();assert.equal(t.findAll(View).length,0);
});
test('For wait settles every removed row even when another row rejects early',async()=>{
 const items=signal(['a','b']),gate=latch();const t=renderTest(()=>For({get each(){return items.value},exitMode:'wait',children:id=>View({id,use:id==='a'?exit(()=>Promise.reject(Error('a failed'))):id==='b'?exit(()=>gate.promise):undefined})}));
 items.value=['c'];for(let i=0;i<12;i++)await Promise.resolve();assert.equal(t.findAll(View).length,0);gate.finish();await assert.rejects(t.settle(),/a failed/);assert.equal(t.find(View).element.attributes.get('id'),'c');t.dispose();
});
import {Scope} from '../../dist/signals/core.js';
test('a completed wait replaces its branch without retaining the build reaction',async()=>{
 let owner;
 const count=()=>{let n=0;for(let r=owner.registrations;r;r=r.previous)n++;return n;};
 const value=signal(1),gate=latch();
 const t=renderTest(()=>{owner=Scope.current();return Show({keyed:true,get when(){return value.value;},exitMode:'wait',children:()=>View({use:exit(()=>gate.promise)})});});
 const before=count();value.value=2;gate.finish();await t.settle();
 assert.equal(count(),before);t.dispose();
});
test('For and Show remove nodes synchronously without async exits, including nested component scopes',()=>{
 const items=signal(['a','b','c']),open=signal(true);
 const Row=p=>View({id:p.item,use:()=>{}});
 const t=renderTest(()=>View({id:'list',children:[For({get each(){return items.value;},children:item=>jsx(Row,{item})}),Show({get when(){return open.value;},children:()=>jsx(Row,{item:'shown'})})]}));
 const host=t.window.root.host,list=t.find('view',{id:'list'}).element;
 const a=t.find('view',{id:'a'}).element,b=t.find('view',{id:'b'}).element,c=t.find('view',{id:'c'}).element,shown=t.find('view',{id:'shown'}).element;
 items.value=['b'];
 open.value=false;
 assert.equal(a.parent,null);
 assert.equal(c.parent,null);
 assert.equal(shown.parent,null);
 assert.equal(b.parent,list.id);
 assert.ok(t.log().includes('remove '+a.id));
 assert.ok(t.log().includes('remove '+c.id));
 assert.ok(t.log().includes('remove '+shown.id));
 assert.deepEqual(host.children(list.id).filter(id=>host.nodes[id].kind==='view'),[b.id]);
 t.dispose();
});
test('For synchronous filter toggle all -> active -> all leaves zero duplicate or stale host nodes',()=>{
 const filter=signal('all');
 const todos=[{id:'1',done:true},{id:'2',done:false},{id:'3',done:false}];
 const Row=p=>View({id:'row-'+p.todo.id});
 const t=renderTest(()=>View({id:'container',children:For({get each(){return filter.value==='all'?todos:todos.filter(x=>!x.done);},children:todo=>jsx(Row,{todo})})}));
 const host=t.window.root.host,container=t.find('view',{id:'container'}).element;
 const rowIds=()=>host.children(container.id).map(id=>host.nodes[id]).filter(n=>n.kind==='view').map(n=>n.attributes.get('id'));
 assert.deepEqual(rowIds(),['row-1','row-2','row-3']);
 filter.value='active';
 assert.deepEqual(rowIds(),['row-2','row-3']);
 filter.value='all';
 assert.deepEqual(rowIds(),['row-1','row-2','row-3']);
 t.dispose();
});

test('cancel resumes frozen effects and listeners and revokes stale hooks',async()=>{
 const open=signal(true),tick=signal(0),gate=latch(),seen=[];
 let clicks=0,done=0;
 const t=renderTest(()=>Show({get when(){return open.value;},children:()=>{
   effect(()=>seen.push(tick.value));
   return Button({onClick:()=>clicks++,use:exit(()=>gate.promise,{onDone:()=>done++})});
 }}));
 const n=t.find('button');open.value=false;tick.value++;open.value=true;
 assert.deepEqual(seen,[0,1]);n.click();assert.equal(clicks,1);
 gate.finish();await t.settle();assert.equal(done,0);t.dispose();
});

test('Presence reverses ending without a second mount or stale onExited',async()=>{
 const {Presence}=await import('../../dist/index.js');
 const present=signal(true),gate=latch();let phase,mounts=0,exited=0;
 const t=renderTest(()=>Presence({get present(){return present.value;},onExited:()=>exited++,children:p=>{
   phase=p;mounts++;return View({use:exit(()=>gate.promise)});
 }}));
 assert.equal(phase.peek(),'open');
 present.value=false;assert.equal(phase.peek(),'ending');
 present.value=true;assert.equal(phase.peek(),'open');assert.equal(mounts,1);
 gate.finish();await t.settle();assert.equal(exited,0);
 present.value=false;await t.settle();assert.equal(phase.peek(),'closed');assert.equal(exited,1);
 t.dispose();
});

test('nested exit callbacks run after physical removal in child-first order',async()=>{
 const outer=signal(true),inner=signal(true),a=latch(),b=latch(),events=[],box=ref();
 const t=renderTest(()=>Show({get when(){return outer.value;},onExited:()=>events.push('outer'),
   children:()=>View({use:exit(()=>a.promise),children:Show({get when(){return inner.value;},
     children:Button({ref:box,use:exit(()=>b.promise)}),onExited:()=>{assert.equal(box.value,undefined);events.push('inner');}})})}));
 inner.value=false;outer.value=false;b.finish();
 for(let i=0;i<12;i++)await Promise.resolve();
 assert.ok(box.value);assert.deepEqual(events,[]);a.finish();await t.settle();
 assert.deepEqual(events,['inner','outer']);t.dispose();
});
for(const exitMode of ['sync','wait','popLayout'])test('For reclaims a leaving key in '+exitMode,async()=>{
 const items=signal(['x']),gate=latch();let count=0;
 const t=renderTest(()=>For({exitMode,get each(){return items.value;},children:()=>{count++;return View({use:exit(()=>gate.promise)});}}));
 const original=t.find('view').element;items.value=[];items.value=['x'];
 assert.equal(t.find('view').element,original);assert.equal(count,1);
 gate.finish();await t.settle();assert.equal(t.find('view').element,original);t.dispose();
});

test('Show fallback revives on false -> true -> false mid-exit, ignores falsy changes, and never triggers onExited',async()=>{
 const open=signal(false),fbRef=ref(),chRef=ref();
 let fbGate=latch(),chGate=latch(),fbMade=0,chMade=0,exited=0;
 const Fallback=()=>{fbMade++;return View({id:'fb',ref:fbRef,use:exit(()=>fbGate.promise)});};
 const Panel=()=>{chMade++;return View({id:'ch',ref:chRef,use:exit(()=>chGate.promise)});};
 const t=renderTest(()=>Show({get when(){return open.value;},children:[jsx(Panel,{}),Else({children:jsx(Fallback,{})})],onExited:()=>exited++}));
 const firstFb=fbRef.value;assert.equal(fbMade,1);
 open.value=null;assert.equal(fbRef.value,firstFb);assert.equal(fbMade,1);assert.equal(exited,0);
 open.value=true;assert.equal(chMade,1);assert.equal(exited,0);
 open.value=false;assert.equal(fbRef.value,firstFb);assert.equal(fbMade,1);assert.equal(t.findAll('view').length,1);
 fbGate.finish();await Promise.resolve();await Promise.resolve();assert.equal(fbRef.value,firstFb);assert.equal(exited,0);
 chGate.finish();await t.settle();assert.equal(chRef.value,undefined);assert.equal(fbRef.value,firstFb);assert.equal(exited,1);
 t.dispose();

 const waitOpen=signal(false),waitGate=latch();let waitFbMade=0,waitChMade=0,waitExited=0;
 const WaitFb=()=>{waitFbMade++;return View({id:'wfb',use:exit(()=>waitGate.promise)});};
 const WaitCh=()=>{waitChMade++;return View({id:'wch'});};
 const w=renderTest(()=>Show({get when(){return waitOpen.value;},exitMode:'wait',children:[jsx(WaitCh,{}),Else({children:jsx(WaitFb,{})})],onExited:()=>waitExited++}));
 const firstWaitFb=w.find('view').element;
 waitOpen.value=true;waitOpen.value=false;
 waitGate.finish();await w.settle();
 assert.equal(waitFbMade,1);assert.equal(waitChMade,0);assert.equal(waitExited,0);
 assert.equal(w.find('view').element,firstWaitFb);w.dispose();
});

test('Show non-callback children uses a stable branch key across truthy values and revives on a -> empty -> b',async()=>{
 const text=signal('a'),box=ref();
 let gate=latch(),made=0,exited=0;
 const Panel=()=>{made++;return View({ref:box,use:exit(()=>gate.promise),children:expression(()=>text.value)});};
 const t=renderTest(()=>Show({get when(){return text.value;},onExited:()=>exited++,children:jsx(Panel,{})}));
 const first=box.value;assert.equal(made,1);assert.equal(t.find('view').text,'a');
 text.value='b';assert.equal(box.value,first);assert.equal(made,1);assert.equal(exited,0);assert.equal(t.find('view').text,'b');
 text.value='';assert.equal(t.findAll('view').length,0);
 text.value='c';assert.equal(box.value,first);assert.equal(made,1);assert.equal(t.findAll('view').length,1);assert.equal(t.find('view').text,'c');
 gate.finish();await t.settle();assert.equal(box.value,first);assert.equal(exited,0);
 gate=latch();text.value='';gate.finish();await t.settle();assert.equal(box.value,undefined);assert.equal(exited,1);
 t.dispose();

 const waitText=signal('a'),waitGate=latch();let waitMade=0,waitFbMade=0,waitExited=0;
 const WaitPanel=()=>{waitMade++;return View({id:'wp',use:exit(()=>waitGate.promise),children:expression(()=>waitText.value)});};
 const WaitFb=()=>{waitFbMade++;return View({id:'wfb'});};
 const w=renderTest(()=>Show({get when(){return waitText.value;},exitMode:'wait',children:[jsx(WaitPanel,{}),Else({children:jsx(WaitFb,{})})],onExited:()=>waitExited++}));
 const firstWait=w.find('view').element;
 waitText.value='';waitText.value='b';
 waitGate.finish();await w.settle();
 assert.equal(waitMade,1);assert.equal(waitFbMade,0);assert.equal(waitExited,0);
 assert.equal(w.find('view').element,firstWait);assert.equal(w.find('view').text,'b');w.dispose();
});

test('Show callback children keys by truthy value while preserving onExited and unkeyed regions stay uncached',async()=>{
 const value=signal('a'),gates=new Map();
 const made=[];let exited=0;
 const nextGate=k=>{const g=latch();gates.set(k,g);return g;};
 const t=renderTest(()=>Show({keyed:true,get when(){return value.value;},onExited:()=>exited++,children:v=>{
   made.push(v.value);return View({id:v.value,use:exit(()=>nextGate(v.value).promise)});
 }}));
 const firstA=t.find('view').element;assert.deepEqual(made,['a']);
 value.value='';const gateA1=gates.get('a');value.value='a';
 assert.equal(t.find('view').element,firstA);assert.deepEqual(made,['a']);
 gateA1.finish();await t.settle();assert.equal(exited,0);assert.equal(t.find('view').element,firstA);
 value.value='';const gateA2=gates.get('a');value.value='b';
 assert.deepEqual(made,['a','b']);assert.equal(t.find('view').element.attributes.get('id'),'b');
 gateA2.finish();await t.settle();assert.equal(exited,1);
 value.value='c';const gateB=gates.get('b');
 assert.deepEqual(made,['a','b','c']);assert.equal(t.find('view').element.attributes.get('id'),'c');
 gateB.finish();await t.settle();assert.equal(exited,2);t.dispose();

 const sw=signal(true),swGate=latch();let swMade=0;
 const s=renderTest(()=>Switch({children:[Match({get when(){return sw.value;},children:()=>{swMade++;return View({use:exit(()=>swGate.promise)});}})]}));
 const swFirst=s.find('view').element;
 sw.value=false;sw.value=true;
 assert.equal(swMade,2);assert.notEqual(s.find('view').element,swFirst);
 swGate.finish();await s.settle();s.dispose();
});

for (const exitMode of ['sync', 'wait', 'popLayout']) test('For by freezes and revives a replaced row in ' + exitMode, async () => {
  const items = signal([{id: 1, name: 'before'}]), gate = latch(), cells = [];
  const t = renderTest(() => For({
    exitMode, get each() { return items.value; }, by: x => x.id,
    children: item => {
      cells.push(item);
      return View({get id() { return item.value.name; }, use: exit(() => gate.promise)});
    },
  }));
  const first = t.find(View).element;
  items.value = [];
  assert.equal(cells[0].value.name, 'before');
  items.value = [{id: 1, name: 'after'}];
  gate.finish();
  await t.settle();
  assert.equal(t.find(View, {id: 'after'}).element, first);
  assert.equal(cells.length, 1);
  t.dispose();
});

test('Presence wait mode cancels queued build when closed again while first exit is still pending', async () => {
  const { Presence } = await import('../../dist/index.js');
  const visible = signal(true), gate = latch();
  let mounts = 0;
  const t = renderTest(() => Presence({
    get present() { return visible.value; },
    exitMode: 'wait',
    children: () => { mounts++; return View({ id: 'panel', use: exit(() => gate.promise) }); },
  }));
  assert.equal(mounts, 1);
  visible.value = false;
  visible.value = true;
  visible.value = false;
  gate.finish();
  await t.settle();
  assert.equal(mounts, 1, 'cancelled reopen never builds');
  assert.equal(t.findAll(View, { id: 'panel' }).length, 0);
  t.dispose();
});
