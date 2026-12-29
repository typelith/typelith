// @lith-internals
// Navigation: in-memory Navigation API, NavigationStack.entries bound to history, NavigationStack scenes.
import test from 'node:test';import assert from 'node:assert/strict';
import { NavigationStack, Single, Sheet, ListDetail, Show, View, Text, Input, Window, Await, Suspense, VirtualList, onMount, exit, render } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {MemoryNavigation} from '../../dist/window/navigation.js';
import {renderTest} from '../../dist/testing.js';
import {signal,effect,Scope,defer} from '../../dist/signals/index.js';
import {tracked} from '../../dist/signals/tracked.js';
import {expression,Renderer} from '../../dist/runtime/runtime.js';
import {Document,Navigation as BrowserNavigation} from './dom-fixture.mjs';

const codec={encode:es=>'/'+es.slice(1).map(e=>e.id).join('/'),decode:url=>['home',...url.split('/').filter(Boolean)].map(id=>({id}))};
let created=0;
function Page(p){created++;const count=signal(0);return View({id:'page-'+p.entry.id,children:Button({onClick:()=>count.value++,children:expression(()=>p.entry.id+':'+count.value)})});}
const page=e=>Page({entry:e});
const shown=t=>t.findAll('button').map(b=>b.text);

test('MemoryNavigation: push/replace/traverse, events, intercept, cancel and abort',async()=>{
 const nav=new MemoryNavigation('/'),log=[];
 for(const type of ['navigate','currententrychange','navigatesuccess','navigateerror'])nav.addEventListener(type,e=>log.push(type+(e.navigationType?':'+e.navigationType:'')));
 assert.equal(nav.currentEntry.url,'/');assert.equal(nav.canGoBack,false);
 const a=nav.navigate('/a',{state:{n:1},info:'x'});assert.equal((await a.committed).url,'/a');await a.finished;assert.equal(nav.currentEntry.getState().n,1);assert.equal(nav.currentEntry.sameDocument,true);
 const key=nav.currentEntry.key;nav.navigate('/a2',{history:'replace'});assert.equal(nav.currentEntry.key,key);assert.equal(nav.entries().length,2);
 nav.navigate('/b');assert.deepEqual(nav.entries().map(e=>e.url),['/','/a2','/b']);
 await nav.back().finished;assert.equal(nav.currentEntry.url,'/a2');assert.equal(nav.canGoForward,true);await nav.forward().finished;assert.equal(nav.currentEntry.index,2);
 await nav.traverseTo(nav.entries()[0].key).finished;nav.navigate('/c');assert.deepEqual(nav.entries().map(e=>e.url),['/','/c']);
 assert.equal((await nav.traverseTo(nav.currentEntry.key).finished).url,'/c');
 await assert.rejects(nav.traverseTo('missing').finished,{name:'InvalidStateError'});
 log.length=0;const cancel=e=>e.preventDefault();nav.addEventListener('navigate',cancel);const canceled=nav.navigate('/no');
 await assert.rejects(canceled.committed,{name:'AbortError'});assert.equal(nav.currentEntry.url,'/c');assert.deepEqual(log,['navigate:push','navigateerror']);nav.removeEventListener('navigate',cancel);
 let release;const slow=e=>e.intercept({handler:()=>new Promise(r=>release=r)});nav.addEventListener('navigate',slow);
 const first=nav.navigate('/slow');nav.removeEventListener('navigate',slow);const second=nav.navigate('/fast');
 await assert.rejects(first.finished,{name:'AbortError'});release();await second.finished;assert.equal(nav.currentEntry.url,'/fast');
 const failing=e=>e.intercept({handler:()=>Promise.reject(new Error('load'))});nav.addEventListener('navigate',failing);log.length=0;
 const broken=nav.navigate('/broken');await broken.committed;await assert.rejects(broken.finished,/load/);assert.deepEqual(log,['navigate:push','currententrychange:push','navigateerror']);nav.removeEventListener('navigate',failing);
 const fresh=new MemoryNavigation('/');await assert.rejects(fresh.back().finished,{name:'InvalidStateError'});await assert.rejects(fresh.forward().committed,{name:'InvalidStateError'});
});

test('a listener that navigates takes over: the navigation it interrupts changes nothing',async()=>{
 for(const at of ['navigate','navigateerror']){
  const nav=new MemoryNavigation('/'),changes=[];nav.addEventListener('currententrychange',()=>changes.push(nav.currentEntry.url));
  let inner,outer,first;
  if(at==='navigateerror'){const slow=e=>e.intercept({handler:()=>new Promise(()=>{})});nav.addEventListener('navigate',slow);first=nav.navigate('/slow');nav.removeEventListener('navigate',slow);}
  const redirect=()=>{nav.removeEventListener(at,redirect);inner=nav.navigate('/b');};
  nav.addEventListener(at,redirect);outer=nav.navigate('/a');
  await assert.rejects(outer.committed,{name:'AbortError'});await assert.rejects(outer.finished,{name:'AbortError'});
  assert.equal((await inner.finished).url,'/b');if(first)await assert.rejects(first.finished,{name:'AbortError'});
  assert.deepEqual(nav.entries().map(e=>e.url),first?['/','/slow','/b']:['/','/b']);assert.deepEqual(changes,first?['/slow','/b']:['/b']);
 }
 const canceled=new MemoryNavigation('/'),errors=[];
 canceled.addEventListener('navigateerror',e=>errors.push(e.error));
 canceled.addEventListener('navigate',e=>{
  if(e.destination.url!=='/a')return;
  e.preventDefault();e.signal.addEventListener('abort',()=>canceled.navigate('/b'));
 });
 await assert.rejects(canceled.navigate('/a').finished,{name:'AbortError'});
 assert.equal(canceled.currentEntry.url,'/b');assert.equal(errors.length,1);
 const nav=new MemoryNavigation('/');let ran=0,inner;const once=()=>{nav.removeEventListener('currententrychange',once);inner=nav.navigate('/next');};
 const handle=e=>{if(e.destination.url==='/first')e.intercept({handler:async()=>{ran++;}});};
 nav.addEventListener('navigate',handle);nav.addEventListener('currententrychange',once);
 const outer=nav.navigate('/first');assert.equal((await outer.committed).url,'/first');await assert.rejects(outer.finished,{name:'AbortError'});await inner.finished;
 assert.deepEqual([nav.entries().map(e=>e.url),ran],[['/','/first','/next'],0]);
});

test('deep link restores from url.decode; push/back/forward restore snapshots by entry key',async()=>{
 created=0;let list;
 const t=renderTest(()=>{list=NavigationStack.entries({initial:[{id:'home'}],url:codec});return NavigationStack({get entries(){return list},scene:Single,children:page});},{url:'/inbox/7'});
 assert.deepEqual([...list].map(e=>e.id),['home','inbox','7']);assert.equal(list.length,3);assert.equal(list.at(-1).id,'7');assert.deepEqual(shown(t),['7:0']);
 const nav=t.window.navigation;assert.equal(nav,Window===undefined?null:t.window.navigation);
 list.push({id:'8'});assert.equal(nav.currentEntry.url,'/inbox/7/8');assert.deepEqual(shown(t),['8:0']);
 t.find('button').click();assert.deepEqual(shown(t),['8:1']);
 await list.back().finished;assert.deepEqual([...list].map(e=>e.id),['home','inbox','7']);assert.deepEqual(shown(t),['7:0']);await t.settle();
 await nav.forward().finished;assert.deepEqual([...list].map(e=>e.id),['home','inbox','7','8']);assert.deepEqual(shown(t),['8:0']);
 // Deep-linked entries have no history behind them: back pops by replacing the current entry.
 await nav.back().finished;list.back();assert.deepEqual([...list].map(e=>e.id),['home','inbox']);assert.equal(nav.currentEntry.url,'/inbox');
 list.replace({id:'sent'});assert.deepEqual([...list].map(e=>e.id),['home','sent']);list.reset([{id:'home'}]);assert.equal(list.back(),undefined);
 nav.navigate('/outside/9');assert.deepEqual([...list].map(e=>e.id),['home','outside','9']);
 t.dispose();
});

test('one history-bound list per window; reload falls back to url.decode, else initial',()=>{
 assert.throws(()=>renderTest(()=>{NavigationStack.entries({initial:[1]});NavigationStack.entries({initial:[2]});return null;}),/at most one/);
 let list;const t=renderTest(()=>{list=NavigationStack.entries({initial:[{id:'home'}]});return null;},{url:'/a/b'});assert.deepEqual([...list].map(e=>e.id),['home']);
 list.push({id:'x'});assert.equal(t.window.navigation.currentEntry.url,'/a/b');t.dispose();
 const u=renderTest(()=>{list=NavigationStack.entries({initial:[{id:'home'}],url:codec});return null;},{url:'/'});assert.deepEqual([...list].map(e=>e.id),['home']);u.dispose();
 // Disposal releases the window slot; the snapshot of the current history entry wins over initial.
 const v=renderTest(()=>{const scoped=NavigationStack.entries({initial:[1]});scoped.dispose();scoped[Symbol.dispose]();list=NavigationStack.entries({initial:[2]});return null;});assert.deepEqual([...list],[1]);v.dispose();
});

const sizes={scroll:{width:200,height:30}};
const listPage=ref=>VirtualList({each:[0,1,2,3,4],size:10,ref,children:i=>Text({children:String(i)})});
const rows=t=>t.findAll(Text).map(n=>n.text);

test('Single places a pushed VirtualList before its first measurement',()=>{
 const stack=tracked.Array(['home']);
 const t=renderTest(()=>NavigationStack({entries:stack,scene:Single,children:id=>id==='home'?null:listPage()}),{sizes});
 stack.push('list');
 assert.deepEqual(rows(t),['0','1','2']);
 t.dispose();
});

test('Await resolves under a cover and its VirtualList lays out on return',async()=>{
 const stack=tracked.Array(['a']),task=Promise.withResolvers(),log=[];
 const t=renderTest(()=>NavigationStack({entries:stack,scene:Single,children:id=>id==='b'?null:Await({
  of:task.promise,pending:Text({children:'waiting'}),children:()=>{
   log.push('ready');
   onMount(()=>log.push('mount'));
   return listPage(el=>log.push(el.getBoundingClientRect().width));
  },
 })}),{sizes});
 assert.deepEqual(rows(t),['waiting']);
 stack.push('b');task.resolve();await t.settle();
 assert.deepEqual(log,['ready']);
 stack.pop();
 assert.deepEqual(log,['ready',200,'mount']);
 assert.deepEqual(rows(t),['0','1','2']);
 await t[Symbol.asyncDispose]();
});

test('Single restores the lower page without committing refs, autofocus or onMount until shown',async()=>{
 const log=[];let stack;
 const t=renderTest(()=>{
  stack=NavigationStack.entries({initial:[],url:codec});
  return NavigationStack({entries:stack,scene:Single,children:e=>{
   if(e.id!=='home')return null;
   log.push('built');
   onMount(()=>log.push('mount'));
   return Input({ref:()=>log.push('ref'),autofocus:true,onFocus:()=>log.push('focus')});
  }});
 },{url:'/detail'});
 assert.deepEqual(log,['built']);
 await stack.back().finished;
 assert.deepEqual(log,['built','ref','focus','mount']);
 assert.equal(t.host.focused(),t.find(Input).element.id);
 t.dispose();
});

test('covering a page keeps its attachment active without repeating setup or accumulating cleanups',()=>{
 const stack=tracked.Array(['a']),tick=signal(0),log=[];let owner;
 const t=renderTest(()=>NavigationStack({entries:stack,scene:Single,children:id=>{
  if(id!=='a')return null;
  owner=Scope.current();
  onMount(()=>log.push('mount'));
  return View({use:()=>{log.push('use');effect(()=>log.push(tick.value));defer(()=>log.push('cleanup'));}});
 }}));
 const count=()=>{let n=0;for(let r=owner.registrations;r;r=r.previous)n++;return n;};
 const before=count();
 for(let i=0;i<100;i++){
  stack.push('b');
  if(i===0){tick.value++;assert.deepEqual(log,['use',0,'mount',1]);}
  stack.pop();
 }
 assert.equal(count(),before);
 t.dispose();
 assert.deepEqual(log,['use',0,'mount',1,'cleanup']);
});

test('removing a never shown page discards its commits and only cleans up setup that ran',async()=>{
 const stack=tracked.Array(['a','b']),log=[];
 const t=renderTest(()=>NavigationStack({entries:stack,scene:Single,children:id=>{
  if(id!=='a')return null;
  defer(()=>log.push('disposed'));
  onMount(()=>log.push('mount'));
  return Input({ref:()=>log.push('ref'),use:()=>{log.push('use');defer(()=>log.push('cleanup'));},
   autofocus:true,onFocus:()=>log.push('focus')});
 }}));
 stack.splice(0,1);await t.settle();
 assert.deepEqual(log,['disposed']);
 await t[Symbol.asyncDispose]();
 assert.deepEqual(log,['disposed']);
});

test('an inner stack and Suspense wait for both pages to have a place',()=>{
 const stack=tracked.Array(['outer','cover']),inner=tracked.Array(['list']),log=[];
 const t=renderTest(()=>NavigationStack({entries:stack,scene:Single,children:id=>id==='cover'?null:
  NavigationStack({entries:inner,scene:Single,children:page=>{
   if(page==='other')return Text({ref:()=>log.push('other'),children:'other'});
   onMount(()=>log.push('mount'));
   return Suspense({fallback:null,children:listPage(()=>log.push('ref'))});
  }})
 }),{sizes});
 assert.deepEqual(log,[]);
 inner.push('other');
 assert.deepEqual(log,[]);
 stack.pop();
 assert.deepEqual(rows(t),['other']);
 assert.deepEqual(log,['other']);
 inner.pop();
 assert.deepEqual(log,['other','ref','mount']);
 assert.deepEqual(rows(t),['0','1','2']);
 t.dispose();
});

test('scene switch moves the same instances; page state survives narrow → wide → narrow',async()=>{
 created=0;const stack=tracked.Array([{id:'list'},{id:'mail'}]);let scenes=0;
 const Wide=p=>{scenes++;return ListDetail(p);};
 const t=renderTest(()=>NavigationStack({get entries(){return stack},get scene(){return Window.innerWidth>=840?Wide:Single},children:page}),{window:{innerWidth:400}});
 assert.deepEqual(shown(t),['mail:0']);t.find('button').click();t.find('button').click();assert.deepEqual(shown(t),['mail:2']);
 t.setWindow({innerWidth:900});await t.settle();assert.deepEqual(shown(t).sort(),['list:0','mail:2']);assert.equal(scenes,1);
 t.find('button',{text:'list:0'}).click();t.setWindow({innerWidth:500});await t.settle();assert.deepEqual(shown(t),['mail:2']);
 t.setWindow({innerWidth:1000});await t.settle();assert.deepEqual(shown(t).sort(),['list:1','mail:2']);assert.equal(created,2);
 // Entries leaving the list unmount through their exits; unplaced entries stay mounted but detached.
 t.setWindow({innerWidth:400});await t.settle();const host=t.window.root.host,listNode=host.nodes.find(n=>n.attributes.get('id')==='page-list');assert.equal(host.connected(listNode.id),false);
 stack.splice(1,1);assert.deepEqual(shown(t),['list:1']);await t.settle();stack.push({id:'next'});assert.deepEqual(shown(t),['next:0']);assert.equal(created,3);
 t.dispose();
});

test('Sheet scene, custom ListDetail isDetail, key identity and exits of removed entries',async()=>{
 created=0;const stack=signal([{id:'a'}]);const finishes=[],finish=()=>{for(const f of finishes.splice(0))f();};const exits=[];
 const Detailed=p=>ListDetail({get entries(){return p.entries},content:p.content,isDetail:e=>e.id.startsWith('d')});
 const scene=signal(Sheet);
 const t=renderTest(()=>NavigationStack({get entries(){return stack.value},get scene(){return scene.value},by:e=>e.id,children:e=>View({use:exit(()=>new Promise(r=>{finishes.push(r);exits.push(e.id);})),children:page(e)})}));
 assert.deepEqual(shown(t),['a:0']);stack.value=[{id:'a'},{id:'b'}];
 const dialog=t.window.root.host.nodes.find(n=>n.attributes.get('role')==='dialog');assert.ok(dialog);assert.deepEqual(shown(t),['a:0','b:0']);
 stack.value=[{id:'a'},{id:'b'}];assert.equal(created,2);
 scene.value=Detailed;await t.settle();assert.deepEqual(shown(t),['b:0']);stack.value=[{id:'a'},{id:'d1'}];
 assert.deepEqual(exits,['b']);assert.deepEqual(shown(t).sort(),['a:0','d1:0']);finish();await t.settle();
 scene.value=Sheet;await t.settle();stack.value=[];assert.deepEqual(shown(t),[]);assert.deepEqual(exits.sort(),['a','b','d1']);finish();await t.settle();
 // A scene asking for an entry outside the list gets nothing.
 let content;const u=renderTest(()=>NavigationStack({entries:[1],scene:p=>{content=p.content;return null;},children:n=>Text({children:String(n)})}));assert.equal(content(2),null);assert.ok(content(1));u.dispose();
 t.dispose();
});

test('tabs keep local stacks with plain arrays; history stays untouched',()=>{
 const a=tracked.Array(['a1']),b=tracked.Array(['b1']),tab=signal('a');
 const t=renderTest(()=>[View({id:'tab-a',children:NavigationStack({entries:a,scene:Single,children:id=>Button({children:id})})}),View({id:'tab-b',children:NavigationStack({entries:b,scene:Single,children:id=>Button({children:id})})})]);
 a.push('a2');b.push('b2');b.push('b3');assert.deepEqual(shown(t),['a2','b3']);assert.equal(t.window.navigation.entries().length,1);
 b.pop();assert.deepEqual(shown(t),['a2','b2']);void tab;t.dispose();
});

test('web: window.navigation is the browser\'s; pushes are intercepted same-document, back restores, reload decodes the URL',async()=>{
 const doc=new Document(),nav=new BrowserNavigation('https://app.test/inbox');doc.defaultView.navigation=nav;let list;created=0;
 const app=render(()=>{list=NavigationStack.entries({initial:[{id:'home'}],url:{encode:es=>'/'+es.slice(1).map(e=>e.id).join('/'),decode:url=>['home',...new URL(url).pathname.split('/').filter(Boolean)].map(id=>({id}))}});return NavigationStack({get entries(){return list},scene:Single,children:page});},doc.body);
 assert.equal(doc.defaultView.navigation,nav);assert.deepEqual([...list].map(e=>e.id),['home','inbox']);
 list.push({id:'42'});assert.equal(nav.currentEntry.url,'https://app.test/inbox/42');assert.deepEqual(nav.loads,[]);
 await list.back().finished;assert.deepEqual([...list].map(e=>e.id),['home','inbox']);await nav.forward().finished;assert.deepEqual([...list].map(e=>e.id),['home','inbox','42']);
 app.dispose();
 let again;const reloaded=render(()=>{again=NavigationStack.entries({initial:[{id:'home'}],url:{encode:()=>'/',decode:url=>['home',...new URL(url).pathname.split('/').filter(Boolean)].map(id=>({id}))}});return null;},doc.body);
 assert.deepEqual([...again].map(e=>e.id),['home','inbox','42']);reloaded.dispose();
 const bare=new Document();const missing=render(()=>View({}),bare.body);assert.throws(()=>render(()=>{NavigationStack.entries({initial:[]});return null;},bare.body),/Navigation API/);missing.dispose();
});

for (const web of [false, true]) test('Sheet: a page pushed over the sheet leaves the page below in place, with its state, '+(web?'web':'memory'),async()=>{
 const stack=tracked.Array(['a','b']),counts=new Map();
 const app=()=>NavigationStack({entries:stack,scene:Sheet,children:id=>{const n=signal(0);counts.set(id,n);return Text({children:expression(()=>id+n.value+' ')});}});
 let text,dialog,dispose;
 if(web){
  const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);const mounted=render(app,root);
  const dialogs=n=>n.getAttribute?.('role')==='dialog'?[n]:n.childNodes.flatMap(dialogs);
  text=()=>root.textContent;dialog=()=>dialogs(root).map(n=>n.textContent).join();dispose=()=>mounted.dispose();
 }else{
  const t=renderTest(app);
  text=()=>t.findAll(Text).map(n=>n.text).join('');dialog=()=>t.getByRole('dialog').element.textContent??t.window.root.host.text(t.getByRole('dialog').element.id);dispose=()=>t.dispose();
 }
 const settled=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
 assert.deepEqual([text(),dialog()],['a0 b0 ','b0 ']);
 counts.get('b').value=5;
 stack.push('c');await settled();assert.deepEqual([text(),dialog()],['b5 c0 ','c0 ']);
 stack.push('d');await settled();assert.deepEqual([text(),dialog()],['c0 d0 ','d0 ']);
 stack.pop();stack.pop();await settled();assert.deepEqual([text(),dialog()],['a0 b5 ','b5 ']);
 assert.equal(counts.size,4);
 dispose();
});

test('MemoryNavigation resolves a relative url and takes a handler that throws', async () => {
  const nav = new MemoryNavigation('app://x/a/b?q=1');
  for (const [href, url] of [['c', 'app://x/a/c'], ['../d', 'app://x/d'], ['?p=2', 'app://x/d?p=2'], ['#top', 'app://x/d?p=2#top'], ['/e/./f', 'app://x/e/f']]) {
    await nav.navigate(href).finished;
    assert.equal(nav.currentEntry.url, url);
  }
  nav.addEventListener('navigate', event => event.intercept({ handler: () => { throw new Error('handler'); } }));
  const result = nav.navigate('g');
  await assert.rejects(result.finished, /handler/);
});

/** How many things wait in the stages of the renderers made while `run` goes. */
async function countWaiting(run){
 const stage=Renderer.prototype.stage,seen=new Set();
 Renderer.prototype.stage=function(...a){seen.add(this);return stage.apply(this,a);};
 try{await run(()=>[...seen].flatMap(r=>[...r.staged.values(),...r.stagedMounts.values()]).reduce((n,q)=>n+(q.size??q.length),0));}
 finally{Renderer.prototype.stage=stage;}
}
/** A part with everything that waits for a place, and a list of what of it ran. */
function partOf(log){let made=0;return()=>{const n=made++;onMount(()=>log.push('mount'+n));
 return Input({ref:()=>log.push('ref'+n),use:()=>log.push('use'+n),autofocus:true,onFocus:()=>log.push('focus'+n)});};}

test('what a covered page shows and takes away again leaves the stage with it',()=>countWaiting(async waiting=>{
 const stack=tracked.Array(['a','b']),on=signal(false),log=[],Part=partOf(log);
 const t=renderTest(()=>NavigationStack({entries:stack,scene:Single,children:id=>id==='a'?Show({get when(){return on.value},children:()=>Part()}):Text({children:id})}));
 const idle=waiting();on.value=true;await t.settle();const one=waiting();assert.ok(one>idle);
 for(let i=0;i<50;i++){on.value=false;await t.settle();assert.equal(waiting(),idle);on.value=true;await t.settle();assert.equal(waiting(),one);}
 assert.deepEqual(log,[]);
 stack.pop();await t.settle();assert.deepEqual(log.sort(),['focus50','mount50','ref50','use50']);assert.equal(waiting(),0);
 // Placed content does not wait, and a second cover starts empty.
 stack.push('c');await t.settle();assert.equal(waiting(),0);on.value=false;await t.settle();stack.pop();await t.settle();assert.equal(log.length,4);
 t.dispose();
}));

test('a stack inside a covered page: what leaves while the outer stage holds it is let go',()=>countWaiting(async waiting=>{
 const outer=tracked.Array(['a','b']),inner=tracked.Array(['x','y']),on=signal(true),log=[],Part=partOf(log);
 const nested=()=>NavigationStack({entries:inner,scene:Single,children:id=>id==='x'?Show({get when(){return on.value},children:()=>Part()}):Text({children:id})});
 const t=renderTest(()=>NavigationStack({entries:outer,scene:Single,children:id=>id==='a'?nested():Text({children:id})}));
 // The inner page gets its place in a page that has none: its things go over to the outer stage.
 inner.pop();await t.settle();const held=waiting();assert.deepEqual(log,[]);
 on.value=false;await t.settle();assert.ok(waiting()<held);const idle=waiting();
 for(let i=0;i<20;i++){on.value=!on.peek();await t.settle();}
 assert.equal(waiting(),idle);
 on.value=true;await t.settle();outer.pop();await t.settle();
 assert.deepEqual(log.sort(),['focus11','mount11','ref11','use11']);assert.equal(waiting(),0);
 t.dispose();
}));

test('an Await that settles in a covered page waits, and is let go when its page or its part leaves',()=>countWaiting(async waiting=>{
 const stack=tracked.Array(['a','b']),on=signal(true),log=[],Part=partOf(log),done=[];
 const late=()=>Await({of:new Promise(r=>done.push(r)),children:()=>Part()});
 const t=renderTest(()=>NavigationStack({entries:stack,scene:Single,children:id=>id==='a'?Show({get when(){return on.value},children:late}):Text({children:id})}));
 // settle() would wait for the promise itself.
 const turn=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
 const idle=waiting();done[0]();await turn();assert.ok(waiting()>idle);
 on.value=false;await turn();const empty=waiting();assert.ok(empty<=idle);
 // One that settles after its part has left adds nothing.
 on.value=true;await turn();on.value=false;await turn();done[1]();await turn();assert.equal(waiting(),empty);
 on.value=true;await turn();done[2]();await turn();assert.deepEqual(log,[]);
 stack.pop();await turn();assert.equal(log.length,4);assert.equal(waiting(),0);
 // The covered page itself leaves the stack.
 stack.push('c');await turn();on.value=false;await turn();on.value=true;await turn();done[3]();await turn();assert.ok(waiting()>0);
 stack.splice(0,1);await turn();assert.equal(waiting(),0);assert.equal(log.length,4);
 t.dispose();
}));

test('a page that is covered gives up the focus and has it again when it is back; one that only changes its place keeps it',async()=>{
 const stack=tracked.Array(['a']),wide=signal(false),on=signal(true),log=[],els=new Map();let side;
 const Split=p=>View({children:expression(()=>p.content(p.entries[p.entries.length-1]))});
 const page=id=>Button({ref:e=>els.set(id,e),
  onFocus:()=>log.push('focus '+id),onBlur:()=>log.push('blur '+id),onKeyDown:()=>log.push('key '+id),children:id});
 const t=renderTest(()=>[Button({ref:e=>{side=e;}}),NavigationStack({entries:stack,get scene(){return wide.value?Split:Single},children:id=>Show({get when(){return id!=='a'||on.value},children:()=>page(id)})})]);
 const focused=()=>t.window.root.host.focused();
 els.get('a').focus();assert.equal(focused(),els.get('a').id);
 wide.value=true;await t.settle();assert.equal(focused(),els.get('a').id,'another scene shows the same page');
 stack.push('b');await t.settle();assert.equal(focused(),null,'nothing out of the window hears the keys');
 stack.pop();await t.settle();assert.equal(focused(),els.get('a').id,'back where it was');
 assert.deepEqual(log,['focus a','blur a','focus a']);
 // What took the focus meanwhile keeps it, and an element that has left the covered page gets none.
 stack.push('b');await t.settle();side.focus();stack.pop();await t.settle();assert.equal(focused(),side.id);
 els.get('a').focus();stack.push('b');await t.settle();on.value=false;await t.settle();stack.pop();await t.settle();assert.equal(focused(),null);
 t.dispose();
});

test('in a browser a text field of a page that is back gets the focus only where the pointer is not a finger',async()=>{
 for(const [finger,field] of [[false,true],[true,true],[true,false]]){
  const doc=new Document(),root=doc.createElement('main'),stack=tracked.Array(['a']);let el;
  doc.defaultView.matchMedia=query=>({matches:query==='(pointer: coarse)'&&finger,addEventListener(){},removeEventListener(){}});
  doc.body.insertBefore(root,null);
  const app=render(()=>NavigationStack({entries:stack,scene:Single,children:id=>id==='b'?Text({children:'b'}):field?Input({ref:e=>{el=e;}}):Button({ref:e=>{el=e;}})}),root);
  const turn=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
  el.focus();assert.equal(doc.activeElement,el);stack.push('b');await turn();assert.notEqual(doc.activeElement,el);
  stack.pop();await turn();assert.equal(doc.activeElement===el,!(finger&&field));
  app.dispose();
 }
});
