// @lith-internals
import test from 'node:test';import assert from 'node:assert/strict';
import {Document} from './dom-fixture.mjs';
import {render,Portal,ref,ResizeObserver} from '../../dist/index.js';
import {jsx} from '../../dist/jsx-runtime.js';
import {registerWebClasses} from '../../dist/web.js';
import {createContext,transform} from '../../../lapis-compiler/dist/lapis-compiler/src/transform.js';
import {webAtoms} from '../../../lapis-compiler/dist/lapis-compiler/src/css.js';
import {WebHost} from '../../dist/host/web/web.js';
import {signal} from '../../dist/signals/index.js';
// App has no finishExits: plain apps wait for promise-driven exits by draining microtasks.
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const find=(node,tag)=>node.tag===tag?node:node.childNodes.map(c=>find(c,tag)).find(Boolean);

test('web real API calls, reactive attrs, mapping, actual event/element identity and delegation cleanup',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);const box=ref(),label=signal('x'),inactive=signal(true),order=[];
 const app=render(()=>jsx('view',{get class(){return label.value;},get role(){return inactive.value ? "presentation" : undefined;},onClick:e=>order.push(['parent',e.currentTarget]),children:[jsx('button',{ref:box,autofocus:true,onClick:e=>order.push(['child',e.currentTarget,e]),children:jsx('text',{children:'hello'})}),jsx('image',{src:'a',alt:'b'}),jsx('icon',{name:'search',size:16}),jsx('scroll',{}),jsx('input',{get value(){return label.value;}}),jsx('html:canvas',{id:'canvas'})]}),root);
 const view=find(root,'div'),button=find(root,'button'),span=find(root,'span');assert.equal(box.value,button);assert.equal(doc.activeElement,button);assert.equal(view.className,'x');assert.equal(root.listeners.get('click').length,1);assert.deepEqual(root.listeners.get('click')[0].options,{capture:true,passive:false});
 const event=span.fire('click');assert.equal(order[0][1],button);assert.equal(order[0][2],event);assert.equal(order[1][1],view);assert.equal(event.currentTarget,null);
 label.value='y';inactive.value=false;assert.equal(view.className,'y');assert.equal(view.attributes.has('role'),false);assert.equal(find(root,'input').value,'y');assert.equal(find(root,'svg').namespaceURI,'http://www.w3.org/2000/svg');assert.equal(find(root,'canvas').attributes.get('id'),'canvas');
 app.dispose();assert.equal(box.value,undefined);assert.equal(root.childNodes.length,0);assert.equal(root.listeners.get('click').length,0);
});
test('web stop propagation, portal event roots (including nested), descriptor restore, host utilities',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);const target=doc.createElement('aside');root.insertBefore(target,null);let calls=0;
 const app=render(()=>jsx('view',{onClick:()=>assert.fail('stopped'),children:jsx('button',{onClick:e=>{calls++;e.stopPropagation();}})}),root);
 const button=find(root,'button'),event=new Event('click');let stopped=0;Object.defineProperty(event,'currentTarget',{configurable:true,value:doc.body});Object.defineProperty(event,'stopPropagation',{configurable:true,value:()=>stopped++});button.fire('click',event);assert.equal(calls,1);assert.equal(stopped,1);assert.equal(event.currentTarget,doc.body);
 app.dispose();
 const portal=render(()=>[Portal({target,children:jsx('button',{onClick:()=>calls++})}),Portal({children:jsx('text',{onClick:()=>calls++,children:'overlay'})})],root);
 find(target,'button').fire('click');find(doc.body,'span').fire('click');assert.equal(calls,3);portal.dispose();assert.equal(doc.body.childNodes.length,1);
 const nested=render(()=>Portal({children:jsx('view',{onClick:()=>calls++,children:Portal({children:jsx('text',{onClick:()=>calls+=10,children:'inner'})})})}),root);
 find(doc.body,'span').fire('click');assert.equal(calls,13);nested.dispose();
 const host=new WebHost(root),node=host.createElement('view');assert.throws(()=>host.measure(node),/unmounted/);host.insert(root,node,null);assert.equal(host.measure(node).width,3);host.setText(node,'ok');host.setAttribute(node,'class',null);host.setAttribute(node,'value',null);assert.equal(node.textContent,'ok');host.requestFrame(t=>assert.equal(t,123));assert.equal(host.next(node),null);assert.equal(host.target(root),root);assert.equal(host.layers(),host.layers());assert.equal(host.hasLayers(),true);host.remove(node);host.remove(node);host.dispose();host.dispose();
 // The removed native stub is replaced by the real Rust-host integration tests.
});
test('Lucide SVG uses shared data, supports aliases, reactive size/class and rejects unknown names',async()=>{
 const {iconPath}=await import('../../dist/host/native/icons.js');
 assert.match(iconPath('search'),/^M/);assert.match(iconPath('activity'),/L/);assert.match(iconPath('accessibility'),/C/);assert.match(iconPath('accessibility'),/Z/);
 assert.equal(iconPath('lucide:search'),iconPath('search'));assert.equal(iconPath('alarm-check'),iconPath('alarm-clock-check'));assert.throws(()=>iconPath('not-an-icon'),/Unknown Lucide/);
 const doc=new Document(),host=new WebHost(doc.body),node=host.createElement('icon');assert.throws(()=>node.getBoundingClientRect(),/unmounted/);
 host.insert(doc.body,node,null);host.setAttribute(node,'name','search');assert.equal(find(node,'path').attributes.get('d'),iconPath('search'));
 host.setAttribute(node,'size','20');assert.equal(node.attributes.get('width'),'20');host.setAttribute(node,'size',null);assert.equal(node.attributes.get('height'),'24');
 host.setAttribute(node,'name',null);assert.equal(find(node,'path').attributes.get('d'),'');node.className={baseVal:''};host.setAttribute(node,'class','icon');assert.equal(node.className.baseVal,'icon');host.setAttribute(node,'class',null);assert.equal(node.className.baseVal,'');host.remove(node);host.dispose();
});
test('HTML escape hatch binds arbitrary attributes through reactive tables',()=>{
 const doc=new Document(),width=signal(10),title=signal('hi');
 const app=render(()=>jsx('html:canvas',{htmlAttributes:[['width',()=>width.value],['title',()=>title.value]]}),doc.body);
 const canvas=find(doc.body,'canvas');assert.equal(canvas.attributes.get('width'),'10');width.value=20;title.value=undefined;
 assert.equal(canvas.attributes.get('width'),'20');assert.equal(canvas.attributes.has('title'),false);app.dispose();
 const other=render(()=>jsx('html:video',{htmlAttributes:[['controls',()=>true],['muted',()=>false]]}),doc.body);
 assert.equal(find(doc.body,'video').attributes.get('controls'),'');other.dispose();
});
test('web retirement skips detached holders and handles detachment during blur',()=>{
 const doc=new Document(),host=new WebHost(doc.body);
 const holder=host.createElement('view');
 holder.getAnimations=()=>assert.fail('detached holders have no visible exit');
 assert.equal(host.startExit(holder,'sync'),undefined);
 assert.equal(holder.hasAttribute('data-ending'),false);
 host.remove(holder);

 const node=host.createElement('button');
 host.insert(doc.body,node,null);
 node.focus();
 node.addEventListener('blur',()=>doc.body.removeChild(node));
 assert.equal(host.startExit(node,'popLayout'),undefined);
 assert.equal(node.isConnected,false);
 assert.throws(()=>node.getBoundingClientRect(),/unmounted/);
 assert.equal(node.hasAttribute('data-ending'),false);
 host.cancelExit(node);
 host.insert(doc.body,node,null);
 node.focus();
 assert.equal(doc.activeElement,node);
 host.remove(node);host.dispose();
});
test('web exit disables focus/events and popLayout uses the containing block coordinates',async()=>{
 const {Show,View,exit}=await import('../../dist/index.js');const {Button}=await import('../../../lapis-primitives/dist/components/index.js');const doc=new Document(),visible=signal(true);let finish,node,clicks=0;
 const gate=new Promise(resolve=>finish=resolve);
 const app=render(()=>View({children:Show({get when(){return visible.value},exitMode:'popLayout',children:Button({ref:el=>node=el,use:exit(()=>gate),onClick:()=>clicks++})})}),doc.body);
 node.focus();node.offsetParent=node.parentNode;node.offsetParent.scrollLeft=10;node.offsetParent.scrollTop=20;
 visible.value=false;node.fire('click');node.focus();assert.equal(clicks,0);assert.equal(doc.activeElement,null);assert.equal(node.style.position,'absolute');assert.equal(node.style.left,'10px');assert.equal(node.style.top,'20px');assert.equal(node.style.width,'3px');assert.equal(node.isConnected,true);
 finish();await flush();assert.equal(node.isConnected,false);app.dispose();
});
test('web scrollX binding: two-way through scroll events, readers clamp, scrollRange; CSS scroll timeline for one container',async()=>{
 const {motionValue,transform,scrollRange}=await import('../../dist/motion.js');
 const doc=new Document(),days=motionValue(0);
 let a,b;
 const app=render(()=>jsx('view',{children:[jsx('scroll',{horizontal:true,scrollX:days,ref:e=>a=e}),jsx('scroll',{horizontal:true,scrollX:days,onScroll:()=>{},ref:e=>b=e})]}),doc.body);
 a.scrollWidth=400;a.clientWidth=100;b.scrollWidth=250;b.clientWidth=100;
 assert.deepEqual(scrollRange(days),{min:0,max:150});
 // the user scrolls a: a writes the value, b follows (on the Web one event later; here the fixture fires synchronously)
 a.scrollLeft=120;a.fire('scroll');assert.equal(days.value,120);assert.equal(b.scrollLeft,120);
 // a TS write moves both; a reader's own (echoed) scroll event is not taken as user input
 days.set(40);assert.equal(a.scrollLeft,40);assert.equal(b.scrollLeft,40);assert.equal(days.value,40);
 b.scrollLeft=10;b.fire('scroll');assert.equal(days.value,10);assert.equal(a.scrollLeft,10);
 app.dispose();
 // one container + transform → opacity: a CSS scroll-driven animation (no per-frame script), keyframes at the input stops
 doc.defaultView.CSS={supports:(p,v)=>p==='animation-timeline'&&v==='scroll()'};
 const y=motionValue(0),fade=transform(y,[0,50,200],[1,0.5,0]);
 let scroller,card;
 const app2=render(()=>jsx('view',{children:[jsx('scroll',{scrollY:y,ref:e=>scroller=e,children:jsx('view',{})}),jsx('view',{ref:e=>card=e,style:{opacity:fade}})]}),doc.body);
 assert.equal(scroller.style['scroll-timeline-axis'],'y');
 const name=scroller.style['scroll-timeline-name'];assert.match(name,/^--lapis-scroll-\d+$/);
 assert.equal(card.style['animation-timeline'],name);assert.equal(card.style['animation-range'],'0px 200px');assert.match(card.style.animation,/^lapis-scroll-\d+ linear both$/);
 assert.equal(doc.body.style['timeline-scope'],name);
 const sheet=find(doc.body,'style');assert.match(sheet.textContent,/0% \{ opacity: 1; \} 25% \{ opacity: 0.5; \} 100% \{ opacity: 0; \}/);
 y.set(100);assert.equal(card.style.opacity??'','','no per-frame script writes: CSS drives the opacity');
 const cardNode=card;app2.dispose();
 assert.equal(cardNode.style['animation-timeline']??'','');assert.equal(sheet.textContent,'');
 // two containers on the value: no CSS timeline (they are synced in script), the binding follows the value
 const z=motionValue(0),fade2=transform(z,[0,100],[1,0]);
 let card3;
 const app3=render(()=>jsx('view',{children:[jsx('scroll',{scrollY:z}),jsx('scroll',{scrollY:z}),jsx('view',{ref:e=>card3=e,style:{opacity:fade2}})]}),doc.body);
 z.set(50);assert.equal(card3.style.animation??'','');assert.equal(card3.style.opacity,'0.5');
 app3.dispose();
});

test('ending waits only for new finite transitions and restores input on cancellation',async()=>{
 const doc=new Document(),root=doc.createElement('main'),node=doc.createElement('div');
 doc.body.insertBefore(root,null);root.insertBefore(node,null);
 const host=new WebHost(root),never=new Promise(()=>{});
 const old={finished:never},spinner={effect:{getComputedTiming:()=>({iterations:Infinity})},finished:never};
 let finish;
 const finite={finished:new Promise(r=>finish=r)};
 node.getAnimations=()=>node.hasAttribute('data-ending')?[old,spinner,{playState:'paused',finished:never},finite]:[old];
 let done=false;
 const wait=host.startExit(node,'popLayout').then(()=>{done=true;});
 assert.equal(node.hasAttribute('data-ending'),true);assert.equal(node.hasAttribute('inert'),true);
 await flush();assert.equal(done,false);
 finish();await wait;assert.equal(done,true);
 host.cancelExit(node);assert.equal(node.hasAttribute('data-ending'),false);assert.equal(node.hasAttribute('inert'),false);
});

test('spring transitions hand timing to ScriptCore and complete the browser animation',async()=>{
 const {setScriptClock}=await import('../../dist/motion/values.js');
 let now=0,frames=[];
 setScriptClock({now:()=>now,requestFrame:fn=>frames.push(fn)});
 const doc=new Document(),root=doc.createElement('main'),node=doc.createElement('div');
 root.insertBefore(node,null);
 doc.defaultView.getComputedStyle=()=>({getPropertyValue:key=>key==='--lapis-spring-bounce'?'0.25':''});
 const host=new WebHost(root);
 const ctx=createContext();
 ctx.add(transform({file:'spring.tsx',text:'import {View} from "@lapisui/core";const v=<View class="ease-spring"><View class="ease-linear"/></View>'}).collections);
 const {table,easing}=webAtoms(ctx);
 assert.match(ctx.cssModule(),/--lapis-spring-duration:initial;--lapis-ease:linear}/);
 assert.doesNotMatch(ctx.cssModule(),/--lapis-spring-bounce/);
 registerWebClasses(table,false,easing);
 try {
   let finish,finished=0,paused=0,timing;
   const transition={transitionProperty:'opacity',playState:'running',currentTime:0,
     effect:{getComputedTiming:()=>({duration:200,delay:0}),updateTiming:o=>{timing=o;}},
     finished:new Promise(r=>finish=r),pause(){paused++;},finish(){finished++;finish();}};
   node.getAnimations=()=>[transition];
   host.setAttribute(root,'class','ease-spring');
   host.setAttribute(node,'class','ease-spring ease-linear');
   node.fire('transitionrun',{propertyName:'opacity'});
   assert.equal(paused,0,'plain child ignores inherited spring metadata');
   host.setAttribute(node,'class','ease-spring');
   node.fire('transitionrun',{propertyName:'opacity'});
   assert.equal(paused,1);assert.deepEqual(timing,{easing:'linear'});
   now=16;frames.splice(0).forEach(fn=>fn(now));
   assert.ok(transition.currentTime>0&&transition.currentTime<200);
   now=180;frames.splice(0).forEach(fn=>fn(now));
   assert.match(timing.easing,/^linear\(1\.0[12]/);
   now=2000;frames.splice(0).forEach(fn=>fn(now));await flush();
   assert.equal(finished,1);assert.equal(transition.currentTime,200);
 } finally {registerWebClasses(undefined);host.dispose();setScriptClock(null);}
});

test('removing a text node does not hand it to ResizeObserver.unobserve (WebKit and Blink throw for non-elements)',async()=>{
 const {Show,View}=await import('../../dist/index.js');const doc=new Document(),visible=signal(true);
 doc.defaultView.ResizeObserver=class{observe(){}disconnect(){}unobserve(n){if(n.nodeType!==1)throw new TypeError('unobserve target must be an Element');}};
 const app=render(()=>View({children:Show({get when(){return visible.value},children:'text'})}),doc.body);
 visible.value=false;await flush();
 app.dispose();
});

test('web stopPropagation from a delegated handler still reaches the listeners on the target', () => {
  const doc = new Document(), root = doc.createElement('main'); doc.body.insertBefore(root, null);
  const seen = [], box = ref();
  const app = render(() => jsx('view', { onClick: () => seen.push('parent'), children: jsx('button', { ref: box, onClick: e => { seen.push('jsx'); e.stopPropagation(); } }) }), root);
  box.value.addEventListener('click', () => seen.push('native'));
  const event = new Event('click'); let stopped = 0;
  Object.defineProperty(event, 'stopPropagation', { configurable: true, value: () => { assert.deepEqual(seen, ['jsx', 'native']); stopped++; } });
  box.value.fire('click', event);
  assert.deepEqual(seen, ['jsx', 'native']); assert.equal(stopped, 1);
  app.dispose();
});

test('web layer roots delegate for every app of the window, whoever opened the first Portal', async () => {
  const doc = new Document(), one = doc.createElement('main'), two = doc.createElement('main'); doc.body.insertBefore(one, null); doc.body.insertBefore(two, null);
  doc.defaultView = { requestAnimationFrame: fn => { fn(0); return 1; } };
  const seen = [];
  const a = render(() => Portal({ children: jsx('button', { onClick: () => seen.push('a') }) }), one);
  const b = render(() => Portal({ children: jsx('text', { onClick: () => seen.push('b'), children: 'b' }) }), two);
  await flush();
  find(doc.body, 'span').fire('click');
  assert.deepEqual(seen, ['b']);
  b.dispose(); a.dispose();
});

test('web measures the layout box, skips hidden elements in the tab order and takes its style sheets along', () => {
  const doc = new Document(), root = doc.createElement('main'); doc.body.insertBefore(root, null); doc.head = doc.createElement('head');
  doc.defaultView = { requestAnimationFrame: fn => { fn(0); return 1; }, getComputedStyle: node => ({ display: node.style.display ?? 'block', visibility: node.style.visibility ?? 'visible' }) };
  const host = new WebHost(root);
  const make = (tag, parent = root) => { const node = host.createElement(tag); host.insert(parent, node, null); return node; };
  const box = make('view'); box.offsetWidth = 30; box.offsetHeight = 40;
  const sizes = []; const observer = new ResizeObserver(entries => sizes.push(entries[0].contentRect.width, entries[0].contentRect.height));
  observer.observe(box); host.resize.flush(); assert.deepEqual(sizes, [30, 40]); observer.disconnect();
  // offsetWidth/Height are rounded: a fractional box keeps its fraction.
  const line = make('view'); line.offsetWidth = 101; line.offsetHeight = 23; sizes.length = 0;
  Object.defineProperty(line, 'getBoundingClientRect', { value: () => ({ x: 0, y: 0, top: 0, left: 0, width: 100.5, height: 22.75 }) });
  observer.observe(line); host.resize.flush(); assert.deepEqual(sizes, [100.5, 22.75]); observer.disconnect();
  const gone = make('view'), unseen = make('view'), shown = make('button'), inGone = make('button', gone), inUnseen = make('button', unseen);
  gone.style.display = 'none'; unseen.style.visibility = 'hidden';
  const back = make('button', unseen); back.style.visibility = 'visible'; inUnseen.style.visibility = 'hidden';
  assert.deepEqual(host.tabOrder(root), [back, shown]);
  make('text'); assert.ok(doc.head.childNodes.length > 0);
  host.dispose(); assert.equal(doc.head.childNodes.length, 0);
});
