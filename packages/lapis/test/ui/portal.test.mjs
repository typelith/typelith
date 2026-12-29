// @lith-internals
// Portal v2: automatic nesting layers, Window.topLayer, plain element targets, modal blocking, portal() handles.
import test from 'node:test';import assert from 'node:assert/strict';
import { Portal, portal, Show, View, Text, createContext, exit, render, Window } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {signal,defer,effect} from '../../dist/signals/index.js';
import { expression } from '../../dist/runtime/runtime.js';
import {Document} from './dom-fixture.mjs';
// App has no finishExits: plain apps wait for promise-driven exits by draining microtasks.
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};

const layerOf=(t,label)=>{const host=t.window.root.host;let n=t.find('button',{text:label}).element.id;const roots=host.layers();while(host.nodes[n].parent!==roots.hierarchy&&host.nodes[n].parent!==roots.top)n=host.nodes[n].parent;return n;};

test('automatic Portals stack depth first by scope nesting; topLayer stays above the hierarchy',()=>{
 const showC=signal(false),showD=signal(false);let top;
 const t=renderTest(()=>[
  Portal({children:[Button({children:'A'}),Portal({children:Button({children:'B'})}),Show({get when(){return showD.value},children:Portal({children:Button({children:'D'})})})]}),
  Show({get when(){return showC.value},children:Portal({children:Button({children:'C'})})}),
  Portal({get target(){return Window.topLayer},children:[Button({children:'T'}),Portal({children:Button({children:'T2'})})]}),
 ]);
 const host=t.window.root.host,roots=host.layers();
 showC.value=true;showD.value=true;
 assert.deepEqual(host.children(roots.hierarchy),['A','B','D','C'].map(name=>layerOf(t,name)));
 assert.deepEqual(host.children(roots.top),['T','T2'].map(name=>layerOf(t,name)));
 assert.deepEqual(host.children(0).slice(-2),[roots.hierarchy,roots.top]);
 top=t.window.topLayer;assert.equal(top,host.element(roots.top));assert.equal(top.contains(t.find('button',{text:'T2'}).element),true);assert.equal(top.contains(t.find('button',{text:'A'}).element),false);assert.equal(top.contains(null),false);
 // Layer containers cover the window and pass hits through to their content.
 const a=host.nodes[layerOf(t,'A')];assert.equal(a.hitThrough,true);assert.deepEqual([a.styles.position,a.styles.top,a.styles.left],['absolute',0,0]);
 t.dispose();assert.equal(host.children(0).length,0);
});

test('modal blocks lower layers and the app content; its child layers and topLayer stay interactive',async()=>{
 const open=signal(false),clicks=[];
 const press=name=>()=>clicks.push(name);
 const t=renderTest(()=>[
  Button({onClick:press('app'),children:'app'}),
  Portal({children:Button({onClick:press('below'),children:'below'})}),
  Portal({get target(){return Window.topLayer},children:Button({onClick:press('toast'),children:'toast'})}),
  Show({get when(){return open.value},children:Portal({modal:true,children:[Button({onClick:press('modal'),autofocus:true,children:'modal'}),Portal({children:Button({onClick:press('child'),children:'child'})})]})}),
 ]);
 t.find('button',{text:'app'}).focus();open.value=true;
 for(const name of ['app','below','toast','modal','child'])t.find('button',{text:name}).click();
 assert.deepEqual(clicks,['toast','modal','child']);
 t.find('button',{text:'app'}).focus();assert.notEqual(t.find('button',{text:'app'}).element.host.active,t.find('button',{text:'app'}).element.id);
 t.find('button',{text:'modal'}).focus();t.find('button',{text:'modal'}).key('Tab');assert.equal(t.window.root.host.active,t.find('button',{text:'child'}).element.id);t.find('button',{text:'child'}).key('Tab');assert.equal(t.window.root.host.active,t.find('button',{text:'toast'}).element.id);
 assert.ok(t.log().some(line=>line.startsWith('setInert ')&&line.endsWith(' true')));
 open.value=false;await t.settle();clicks.length=0;t.find('button',{text:'app'}).click();t.find('button',{text:'below'}).click();assert.deepEqual(clicks,['app','below']);
 t.dispose();
});

test('a topLayer modal blocks the whole hierarchy and earlier topLayer layers',()=>{
 const clicks=[];
 const t=renderTest(()=>[Portal({children:Button({onClick:()=>clicks.push('h'),children:'h'})}),Portal({get target(){return Window.topLayer},children:Button({onClick:()=>clicks.push('t1'),children:'t1'})}),Portal({get target(){return Window.topLayer},modal:true,children:Button({onClick:()=>clicks.push('t2'),children:'t2'})})]);
 for(const name of ['h','t1','t2'])t.find('button',{text:name}).click();assert.deepEqual(clicks,['t2']);t.dispose();
});

test('element targets are plain insertion; modal there is an error; target is read once',()=>{
 const holder=signal(undefined),which=signal(0);let reads=0;
 const t=renderTest(()=>[View({id:'a',ref:el=>holder.value??=el}),View({id:'b'}),Show({get when(){return holder.value},children:()=>Portal({get target(){reads++;return which.value?undefined:holder.value},children:Text({children:'inside'})})})]);
 const a=t.find(View,{id:'a'}).element;assert.equal(t.find(Text).element.parent,a.id);which.value=1;assert.equal(t.find(Text).element.parent,a.id);assert.equal(reads,1);t.dispose();
 assert.throws(()=>renderTest(()=>{const box=signal();return [View({ref:box}),Show({get when(){return box.value},children:()=>Portal({target:box.value,modal:true,children:'x'})})];}),/modal requires/);
});

test('closing a parent layer closes its children; exits run before the nodes leave',async()=>{
 const shown=signal(true);let finish;const exited=[];
 const t=renderTest(()=>Show({get when(){return shown.value},children:Portal({children:[Button({children:'parent'}),Portal({children:Button({use:exit(()=>new Promise(r=>{finish=r;exited.push('child')})),children:'child'})})]})}));
 const host=t.window.root.host;shown.value=false;assert.deepEqual(exited,['child']);assert.equal(host.children(host.layers().hierarchy).length,2);
 finish();await t.settle();assert.equal(host.children(host.layers().hierarchy).length,0);t.dispose();
});

test('portal() handles: owned by the current scope, unowned from event handlers, dispose and asyncDispose',async()=>{
 const shown=signal(true),Theme=createContext('outer');let handle,owned,finish,seen;
 const t=renderTest(()=>Theme.Provider({value:'inner',children:Show({get when(){return shown.value},children:()=>{owned=portal(()=>Text({children:Theme.value}));return Button({onClick:()=>{handle=portal(()=>Button({use:exit(()=>new Promise(r=>finish=r)),children:'late'}));},children:'open'});}})}));
 assert.equal(t.findAll(Text)[0].text,'inner');
 t.find('button',{text:'open'}).click();assert.equal(t.findAll('button').length,2);
 shown.value=false;await t.settle();assert.equal(t.findAll(Text).length,0);assert.equal(t.find('button').text,'late');
 const done=handle[Symbol.asyncDispose]();assert.equal(t.findAll('button').length,0);assert.equal(t.window.root.host.nodes.some(n=>n.exiting&&n.parent!==null),true);finish();await done;
 assert.equal(t.window.root.host.children(t.window.root.host.layers().hierarchy).length,0);await handle[Symbol.asyncDispose]();
 // dispose / Symbol.dispose remove immediately.
 let quick;const u=renderTest(()=>Button({onClick:()=>{quick=portal(()=>Text({children:'q'}));},children:'go'}));u.find('button').click();assert.equal(u.find(Text).text,'q');quick[Symbol.dispose]();assert.equal(u.findAll(Text).length,0);quick.dispose();
 assert.throws(()=>portal(()=>null),/render scope/);
 seen=owned;assert.ok(seen);u.dispose();t.dispose();
});

test('a portal opened by an event belongs to its window: it finds it later, outlives the component, and ends with it',async()=>{
 const tick=signal(0),shown=signal(true),log=[];
 const t=renderTest(()=>Show({get when(){return shown.value},children:()=>Button({onClick:()=>{portal(()=>{effect(()=>{log.push([tick.value,Window.topLayer===t.window.topLayer]);});defer(()=>log.push('closed'));return Text({children:'late'});});},children:'open'})}));
 const other=renderTest(()=>Button({onClick:()=>{tick.value++;},children:'tick'}));
 t.find('button').click();shown.value=false;await t.settle();
 tick.value++;other.find('button').click();
 assert.deepEqual(log,[[0,true],[1,true],[2,true]]);assert.equal(t.find(Text).text,'late');
 other.dispose();t.dispose();assert.equal(log.at(-1),'closed');tick.value++;assert.equal(log.length,4);
});

test('events bubble through the real node tree; Element listeners and contains()',()=>{
 const log=[];let inner,layer;
 const t=renderTest(()=>View({onClick:()=>log.push('source parent'),children:Portal({get target(){layer=Window.topLayer;return layer},children:View({onClick:()=>log.push('portal view'),children:Button({ref:el=>inner=el,children:'x'})})})}));
 const listener=e=>log.push('topLayer '+(e.currentTarget===layer));layer.addEventListener('click',listener);
 t.find('button').click();layer.removeEventListener('click',listener);layer.removeEventListener('click',listener);t.find('button').click();
 assert.deepEqual(log,['portal view','topLayer true','portal view']);assert.equal(layer.contains(inner),true);assert.equal(inner.contains(layer),false);t.dispose();
});

test('web: fixed layer roots, inert below a modal, delegated content events, full cleanup',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);const open=signal(true),clicks=[];let top;
 const app=render(()=>{top=Window.topLayer;return [Button({children:'app'}),Portal({children:Button({onClick:()=>clicks.push('below'),children:'below'})}),Show({get when(){return open.value},children:Portal({modal:true,children:Button({onClick:()=>clicks.push('modal'),children:'modal'})})})]},root);assert.equal(doc.defaultView.topLayer,undefined);
 const [hierarchy,upper]=doc.body.childNodes.filter(n=>n.attributes.has('data-lapis-layer-root'));
 assert.deepEqual([hierarchy.style.position,hierarchy.style.pointerEvents,upper.style.zIndex],['fixed','none','2147483647']);assert.equal(top,upper);
 assert.match(doc.body.childNodes.find(n=>n.tag==='style').textContent,/pointer-events:auto/);
 const [below,modal]=hierarchy.childNodes;assert.equal(below.attributes.has('data-lapis-layer'),true);assert.equal(below.attributes.has('inert'),true);assert.equal(modal.attributes.has('inert'),false);assert.equal(root.attributes.has('inert'),true);
 const button=node=>node.getAttribute?.('role')==='button'?node:node.childNodes.map(button).find(Boolean);button(modal).fire('click');assert.deepEqual(clicks,['modal']);
 open.value=false;return flush().then(()=>{
  assert.equal(below.attributes.has('inert'),false);assert.equal(root.attributes.has('inert'),false);
  root.setAttribute('inert','');open.value=true;open.value=false;return flush();
 }).then(()=>{assert.equal(root.attributes.has('inert'),true);app.dispose();assert.deepEqual(doc.body.childNodes,[root]);});
});

test('closing a blocked layer clears its inert state; staged element targets move in on reveal; portal() errors dispose',async()=>{
 const below=signal(true),errors=[];
 const t=renderTest(()=>[Show({get when(){return below.value},children:Portal({children:Button({children:'below'})})}),Portal({modal:true,children:Button({onClick:()=>{try{portal(()=>'x',{target:t.window.root,modal:true});}catch(e){errors.push(e.message);}},children:'modal'})})]);
 const host=t.window.root.host,layer=host.nodes[t.window.root.host.nodes.find(n=>n.kind==='view'&&n.attributes.get('role')==='button').id].parent;assert.equal(host.nodes[layer].inert,true);
 below.value=false;assert.equal(host.nodes[layer].inert,false);await t.settle();
 t.find('button',{text:'modal'}).click();assert.deepEqual(errors,['Portal modal requires the automatic layer or window.topLayer']);t.dispose();
 const {Suspense,Await}=await import('../../dist/index.js');let resolve;const promise=new Promise(r=>resolve=r),box=signal();
 const u=renderTest(()=>[View({id:'target',ref:box}),Show({get when(){return box.value},children:()=>Suspense({fallback:Text({children:'wait'}),children:[Await({of:promise,children:v=>Text({children:expression(()=>v.value)})}),Portal({target:box.value,children:Text({children:'moved'})})]})})]);
 assert.equal(u.findAll(Text).some(n=>n.text==='moved'),false);resolve('done');await u.settle();await Promise.resolve();
 const moved=u.findAll(Text).find(n=>n.text==='moved');assert.equal(moved.element.parent,u.find(View,{id:'target'}).element.id);u.dispose();
});

test('a modal blocks the page that is mounted after it, until it closes',async()=>{
 const open=signal(true),more=signal(false);
 const page=()=>[Show({get when(){return open.value},children:Portal({modal:true,children:Button({children:'modal'})})}),Button({children:'after'}),Show({get when(){return more.value},children:Button({children:'more'})})];
 const t=renderTest(page),order=()=>t.window.root.host.tabOrder(0).map(id=>t.window.root.host.text(id));
 assert.deepEqual(order(),['modal']);more.value=true;assert.deepEqual(order(),['modal']);
 assert.equal(t.queryByRole('button',{name:'more'}),null);
 open.value=false;await t.settle();assert.deepEqual(order(),['after','more']);assert.ok(t.getByRole('button',{name:'more'}));t.dispose();
 open.value=true;more.value=false;
 const doc=new Document(),app=render(page,doc.body),inert=()=>doc.body.childNodes.filter(n=>n.getAttribute?.('role')==='button').map(n=>n.hasAttribute('inert'));
 assert.deepEqual(inert(),[true]);more.value=true;assert.deepEqual(inert(),[true,true]);
 open.value=false;await flush();assert.deepEqual(inert(),[false,false]);app.dispose();
});
