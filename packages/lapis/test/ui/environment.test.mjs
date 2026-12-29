// @lith-internals
import test from 'node:test';import assert from 'node:assert/strict';
import { Window, Theme, View, Text, Show, For, Portal, ref, render, press } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {WindowView,currentRoot} from '../../dist/window/window.js';
import {publishTestWindow} from '../host/window-globals.mjs';import {jsx,expression} from '../../dist/jsx-runtime.js';
import {ResizeObserver} from '../../dist/runtime/resize.js';
import {signal,effect,defer} from '../../dist/signals/index.js';
import {Document} from './dom-fixture.mjs';
test('Window statics read the nearest render root, are tracked and fall back to the dispatching event window',()=>{
 assert.throws(()=>Window.innerWidth,/render scope/);const seen=[],clicked=[];
 const t=renderTest(()=>{effect(()=>seen.push([Window.innerWidth,Window.innerHeight,Window.devicePixelRatio,Window.systemColorScheme,Window.reducedMotion,Window.fontScale,Window.safeArea.top,Window.keyboard.visible,Window.active]));return Button({onClick:()=>clicked.push(Window.innerWidth)});},{window:{innerWidth:500,innerHeight:400}});
 const unpublishT=publishTestWindow(t.window,Window,WindowView);
 assert.equal(globalThis.window,t.window);assert.equal(globalThis.Window,Window);assert.equal(window.innerWidth,500);
 const u=renderTest(()=>Button({onClick:()=>clicked.push(Window.innerWidth)}),{window:{innerWidth:200}});const unpublishU=publishTestWindow(u.window,Window,WindowView);assert.equal(globalThis.window,u.window);
 t.setWindow({innerWidth:600,innerHeight:300,devicePixelRatio:2,colorScheme:'dark',reducedMotion:true,fontScale:1.25,safeArea:{top:2,right:3,bottom:4,left:5},keyboard:{height:30,visible:true},active:false});assert.equal(seen.length,2);assert.deepEqual(seen[1],[600,300,2,'dark',true,1.25,2,true,false]);
 t.setWindow({safeArea:{top:2,right:3,bottom:4,left:5},innerWidth:600});assert.equal(seen.length,2);
 t.find('button').click();u.find('button').click();assert.deepEqual(clicked,[600,200]);assert.throws(()=>Window.innerWidth,/render scope/);
 assert.equal(t.window.root,t.find('button').element.host.element(0));const layer=t.window.topLayer;
 assert.ok(layer);assert.notEqual(layer,t.window.root);assert.notEqual(layer,u.window.topLayer);assert.equal(t.window.topLayer,layer);
 u.dispose();unpublishU();assert.equal(globalThis.window,t.window);t.dispose();unpublishT();assert.equal('window' in globalThis,false);assert.equal('Window' in globalThis,false);
});
test('a drag of the window rebuilds nothing between two breakpoints, and each member of Window is tracked by itself',()=>{
 let tiles=0;const runs={wide:0,width:0,active:0,keyboard:0};
 const Tile=()=>{tiles++;return View({})};
 const t=renderTest(()=>{
   effect(()=>{Theme.screen('md');runs.wide++});effect(()=>{Window.innerWidth;runs.width++});effect(()=>{Window.active;runs.active++});effect(()=>{Window.keyboard;runs.keyboard++});
   // new items whenever it runs, as the rows of a grid that counts its columns
   return For({get each(){return Array.from({length:Theme.screen('md')?6:3},()=>({}))},children:()=>jsx(Tile,{})});
 },{window:{innerWidth:1200}});
 assert.equal(tiles,6);
 for(let width=1199;width>=768;width--)t.setWindow({innerWidth:width});
 assert.deepEqual([tiles,runs.wide,runs.width],[6,1,433]);
 t.setWindow({innerWidth:767});assert.deepEqual([tiles,runs.wide],[9,2]);
 for(let width=766;width>=500;width--)t.setWindow({innerWidth:width});
 assert.deepEqual([tiles,runs.wide,t.findAll('view').length],[9,2,3]);
 const width=runs.width;t.setWindow({active:false});t.setWindow({keyboard:{height:200,visible:true}});
 assert.deepEqual([tiles,runs.width,runs.active,runs.keyboard],[9,width,2,2]);
 t.setWindow({innerWidth:900});assert.deepEqual([tiles,runs.wide],[15,3]);t.dispose();
});
test('a cleanup of a window that closes may ask for a breakpoint nobody asked for before',()=>{
 const asked=[];
 const t=renderTest(()=>{const root=currentRoot();defer(()=>asked.push(Theme.screen('md')));defer(()=>setTimeout(()=>asked.push(root.atLeast(1000),root.atLeast(1400))));return View({})},{window:{innerWidth:1200}});
 t.dispose();assert.deepEqual(asked,[true]);
 return new Promise(resolve=>setTimeout(resolve,5)).then(()=>assert.deepEqual(asked,[true,true,false]));
});
test('Theme merges at provider time, inherits raw paired colors, supports late children and Portal; switches preserve the mounted palette',async()=>{
 const color=signal('#a'),shown=signal(false),seen=[];let first;
 const Read=()=>{effect(()=>seen.push(Theme.value));return Text({children:expression(()=>Theme.color('background')+Theme.color('brand-500'))})};
 const Inner=()=>{
   effect(()=>{first=[Theme.color('background'),Theme.spacing('2'),Theme.radius('sm'),Theme.fontSize('base'),Theme.screen('md')]});
   return Show({get when(){return shown.value},children:Portal({children:jsx(Read,{})})});
 };
 const t=renderTest(()=>Theme.Provider({
   get value(){return {colors:{'brand-500':color.value}}},
   children:[jsx(Read,{}),Theme.Provider({value:{spacing:{'2':22}},children:jsx(Inner,{})})],
 }),{theme:{colors:{background:{light:'#fff',dark:'#000'}}},window:{innerWidth:800}});
 assert.deepEqual(first,['#fff',22,2,16,true]);assert.equal(seen[0].colors.background,'#fff');
 const initial=t.findAll('text')[0].element;
 color.value='#b';assert.equal(seen.length,2);assert.equal(t.findAll('text')[0].text,'#fff#b');assert.equal(t.findAll('text')[0].element,initial);
 // Window.innerWidth stays tracked; a system switch updates the effective palette.
 t.setWindow({colorScheme:'dark',innerWidth:700});assert.equal(first[4],false);
 for(let i=0;i<10;i++)await Promise.resolve();shown.value=true;
 assert.equal(t.findAll('text')[0].text,'#000#b');assert.equal(t.findAll('text').at(-1).text,'#000#b');assert.equal(seen.at(-1).colors['brand-500'],'#b');assert.equal(seen[0].colors['brand-500'],'#a');t.dispose();
});
test('ResizeObserver deterministic sizes, initial delivery, maximum four rounds and no removed targets',async()=>{
 const open=signal(true),box=ref(),seen=[];let observer;
 const t=renderTest(()=>Show({get when(){return open.value},children:View({id:'box',ref:box,use:el=>{observer=new ResizeObserver(entries=>seen.push(entries.map(e=>[e.target,e.contentRect.width,e.contentRect.height])));observer.observe(el);observer.observe(el);defer(()=>observer.disconnect());}})}),{sizes:{box:{width:20,height:30}}});
 assert.deepEqual(seen[0],[[box.value,20,30]]);assert.equal(box.value.getBoundingClientRect().toJSON().right,20);t.flushResize();assert.equal(seen.length,1);t.setSize(box.value,40,50);assert.equal(seen[1][0][1],40);
 const element=box.value;observer.disconnect();let rounds=0;observer=new ResizeObserver(()=>{rounds++;t.setSize(element,rounds+50,10)});observer.observe(element);t.flushResize();assert.equal(rounds,4);open.value=false;t.flushResize();assert.equal(rounds,4);await t.settle();observer.unobserve(element);observer.unobserve(element);t.dispose();
 assert.throws(()=>new ResizeObserver(()=>{}).observe({}),/UI element/);
});
test('ResizeObserver spans windows and disconnects each host independently',()=>{
 const a=renderTest(()=>View({})),b=renderTest(()=>View({}));let calls=0;
 const observer=new ResizeObserver(()=>calls++);observer.observe(a.find('view').element);observer.observe(b.find('view').element);a.flushResize();b.flushResize();assert.equal(calls,2);a.dispose();b.setSize(b.find('view').element,10,10);assert.equal(calls,3);observer.disconnect();b.dispose();
});
function events(object={}) {const listeners=new Map();return Object.assign(object,{addEventListener:(name,fn)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},removeEventListener:(name,fn)=>listeners.get(name)?.delete(fn),emit:name=>{for(const fn of [...listeners.get(name)??[]])fn()},listeners});}
test('web observes window/media/visual viewport, creates theme wrapper, filters zero and disconnected sizes',()=>{
 const doc=new Document();events(doc);doc.visibilityState='visible';doc.hasFocus=()=>true;
 const dark=events({matches:false}),motion=events({matches:false}),ratio=events({matches:true}),visual=events({width:800,height:600,offsetTop:0});let deliver,stopped=false;
 doc.defaultView=events({innerWidth:800,innerHeight:600,devicePixelRatio:2,visualViewport:visual,matchMedia:q=>q.includes('color-scheme')?dark:q.includes('reduced-motion')?motion:ratio,getComputedStyle:()=>({fontSize:'20px',paddingTop:'1px',paddingRight:'2px',paddingBottom:'3px',paddingLeft:'4px'}),requestAnimationFrame:fn=>{fn(0);return 1},ResizeObserver:class {constructor(fn){deliver=fn}observe(){}unobserve(){}disconnect(){stopped=true}}});
 const box=ref(),seen=[],views=[];const open=signal(true);
 Theme.setColorScheme('dark');
 const app=render(()=>Theme.Provider({value:{colors:{background:{light:'#ffffff',dark:'#111827'}}},children:jsx(()=>{effect(()=>views.push({fontScale:Window.fontScale,safeArea:Window.safeArea,keyboard:Window.keyboard,active:Window.active,colorScheme:Window.systemColorScheme,width:Window.innerWidth}));return Show({get when(){return open.value},children:View({ref:box,use:el=>{const ro=new ResizeObserver(entries=>seen.push(entries));ro.observe(el);defer(()=>ro.disconnect())}})});},{})}),doc.body);
 assert.equal(views[0].fontScale,1.25);assert.equal(views[0].safeArea.left,4);assert.equal(box.value.parentNode.style.display,'contents');assert.equal(box.value.parentNode.className,'dark');assert.equal(box.value.parentNode.style['--color-background'],'#111827');
 deliver([{target:box.value,contentRect:{width:0,height:0}}]);assert.equal(seen.length,0);deliver([{target:box.value,contentRect:{width:3,height:4}}]);assert.equal(seen.length,1);
 dark.matches=true;dark.emit('change');motion.matches=true;motion.emit('change');visual.height=400;visual.emit('resize');doc.visibilityState='hidden';doc.emit('visibilitychange');doc.defaultView.innerWidth=700;doc.defaultView.emit('resize');ratio.emit('change');assert.equal(views.at(-1).keyboard.height,200);assert.equal(views.at(-1).active,false);assert.equal(views.at(-1).colorScheme,'dark');assert.equal(views.at(-1).width,700);
 const old=box.value;open.value=false;deliver([{target:old,contentRect:{width:3,height:4}}]);assert.equal(seen.length,1);app.dispose();assert.equal(stopped,true);assert.equal(doc.body.childNodes.length,0);assert.equal([...doc.defaultView.listeners.values()].every(s=>s.size===0),true);
 Theme.setColorScheme('system');
});
test('web shares viewport metrics without patching browser descriptors',()=>{
 const doc=new Document();class BrowserWindow{};const win=events({innerWidth:800,innerHeight:600,devicePixelRatio:1,Window:BrowserWindow,requestAnimationFrame:fn=>{fn(0);return 1}});
 Object.defineProperty(win,'innerWidth',{configurable:false,enumerable:true,get:()=>width});let width=800;doc.defaultView=win;
 const seen=[],other=doc.createElement('div');doc.body.insertBefore(other,null);
 const a=render(()=>{effect(()=>seen.push([win.innerWidth,win.innerHeight,Window.innerWidth,Window.innerHeight]));return View({})},doc.body);
 const b=render(()=>View({}),other);
 assert.deepEqual(seen,[[800,600,800,600]]);assert.equal('root' in win,false);assert.equal('colorScheme' in win,false);assert.equal('innerWidth' in BrowserWindow,false);assert.equal(Object.getOwnPropertyDescriptor(win,'innerWidth').configurable,false);
 width=900;win.innerHeight=700;win.emit('resize');assert.deepEqual(seen.at(-1),[900,700,900,700]);
 a.dispose();width=950;win.emit('resize');assert.equal(win.innerWidth,950);assert.equal(seen.length,2);
 b.dispose();assert.equal(Object.getOwnPropertyDescriptor(win,'innerWidth').get(),950);assert.equal(win.innerHeight,700);assert.equal('root' in win,false);assert.equal('innerWidth' in BrowserWindow,false);
 assert.throws(()=>Window.innerWidth,/render scope/);assert.equal(win.navigation,undefined);
 const c=render(()=>View({}),doc.body);assert.throws(()=>win.navigation??Window.navigation,/render scope|Navigation API/);c.dispose();
});
test('web renders without a defaultView use a detached in-memory window',()=>{
 const doc=new Document();doc.defaultView=null;let read;const app=render(()=>{read=Window.innerWidth;return View({})},doc.body);assert.equal(read,1024);app.dispose();
});
test('testing queries accept capitalized element components',()=>{
 const t=renderTest(()=>Button({children:'press'}));assert.equal(t.find('button').text,'press');assert.equal(t.findAll(View).length,1,'the headless Button is a View');assert.throws(()=>t.findAll(()=>undefined),/built-in/);t.dispose();
});
test('web portal retains its source Theme; an override change applies before refresh',async()=>{
 const doc=new Document(),color=signal('red');let node;
 const app=render(()=>Theme.Provider({get value(){return {colors:{'brand-500':color.value}}},children:Portal({children:View({ref:el=>node=el})})}),doc.body);
 assert.equal(node.parentNode.style['--color-brand-500'],'red');const initial=node;color.value='blue';assert.equal(node.parentNode.style['--color-brand-500'],'blue');assert.equal(node,initial);
 assert.equal(node.parentNode.style['--color-primary'],undefined);
 app.refresh();for(let i=0;i<10;i++)await Promise.resolve();assert.equal(node.parentNode.style['--color-brand-500'],'blue');app.dispose();
});
test('web viewport changes coalesce per frame and queued work is harmless after disposal',()=>{
 const doc=new Document(),frames=[];doc.defaultView=events({innerWidth:800,innerHeight:600,requestAnimationFrame:fn=>{frames.push(fn);return frames.length}});const seen=[];
 const app=render(()=>{effect(()=>seen.push([Window.innerWidth,Window.innerHeight]));return View({})},doc.body);
 doc.defaultView.innerWidth=900;doc.defaultView.emit('resize');doc.defaultView.innerHeight=700;doc.defaultView.emit('resize');assert.equal(seen.length,1);assert.equal(frames.length,1);frames.shift()();assert.deepEqual(seen,[[800,600],[900,700]]);
 doc.defaultView.emit('resize');app.dispose();frames.shift()();assert.equal(seen.length,2);
});
test('web knows that the window left the front, or came back, before the next frame',()=>{
 const doc=new Document(),frames=[];let front=true;events(doc);doc.visibilityState='visible';doc.hasFocus=()=>front;
 doc.defaultView=events({innerWidth:800,innerHeight:600,requestAnimationFrame:fn=>{frames.push(fn);return frames.length}});const seen=[];
 const app=render(()=>{effect(()=>seen.push(Window.active));return View({})},doc.body);
 front=false;doc.defaultView.emit('blur');assert.deepEqual(seen,[true,false]);
 front=true;doc.defaultView.emit('focus');assert.deepEqual(seen,[true,false,true]);
 doc.visibilityState='hidden';doc.emit('visibilitychange');assert.deepEqual(seen,[true,false,true,false]);
 assert.equal(frames.length,1);frames.shift()();assert.equal(seen.length,4);
 app.dispose();assert.equal([...doc.defaultView.listeners.values(),...doc.listeners.values()].every(s=>s.size===0),true);
});
test('web resize budget spans browser callbacks in one frame and filters mixed zero targets',()=>{
 const doc=new Document(),frames=[];let deliver,observer,one,two,size=1,calls=0;
 doc.defaultView={requestAnimationFrame:fn=>{frames.push(fn);return frames.length},ResizeObserver:class{constructor(fn){deliver=fn}observe(){}unobserve(){}disconnect(){}}};
 const app=render(()=>[View({ref:el=>one=el}),View({ref:el=>two=el})],doc.body);
 Object.defineProperty(one,'getBoundingClientRect',{configurable:true,value:()=>({width:size,height:1})});Object.defineProperty(two,'getBoundingClientRect',{configurable:true,value:()=>({width:0,height:0})});
 observer=new ResizeObserver(entries=>{assert.equal(entries.length,1);calls++;size++});observer.observe(one);observer.observe(two);
 deliver([{target:one,contentRect:{width:1,height:1}},{target:two,contentRect:{width:0,height:0}}]);assert.equal(calls,4);
 deliver([{target:one,contentRect:{width:size,height:1}}]);assert.equal(calls,4);frames.shift()();deliver([{target:one,contentRect:{width:size,height:1}}]);assert.equal(calls,8);app.dispose();
});
test('delayed simple gestures retain their event window',()=>{
 let width;const t=renderTest(()=>Button({use:[press({onLongPress:()=>width=Window.innerWidth})]}),{window:{innerWidth:321}});t.find('button').pointer('pointerdown',0,0);t.advance(500);assert.equal(width,321);assert.throws(()=>Window.innerWidth,/render scope/);t.dispose();
});
test('web observers registered after mount get their initial size without another browser resize',async()=>{
 const doc=new Document();const app=render(()=>[View({id:'one'}),View({id:'two'})],doc.body);const nodes=doc.body.childNodes.filter(n=>n.attributes.has('id'));let calls=0;
 const observer=new ResizeObserver(entries=>{calls++;assert.equal(entries.length,2)});observer.observe(nodes[0]);observer.observe(nodes[1]);await Promise.resolve();assert.equal(calls,1);observer.disconnect();app.dispose();
});
test('resize delivery filters targets removed or unobserved by an earlier callback in the same round',()=>{
 const open=signal(true);const t=renderTest(()=>Show({get when(){return open.value},children:View({})}));const element=t.find(View).element;let calls=0;
 const first=new ResizeObserver(()=>{open.value=false});const second=new ResizeObserver(()=>calls++);first.observe(element);second.observe(element);t.flushResize();assert.equal(calls,0);first.disconnect();second.disconnect();t.dispose();
 const u=renderTest(()=>View({}));const node=u.find(View).element;const before=new ResizeObserver(()=>after.disconnect()),after=new ResizeObserver(()=>calls++);before.observe(node);after.observe(node);u.flushResize();assert.equal(calls,0);u.dispose();
});

test('surface reads share one update across rotation, insets and a keyboard transition',()=>{
 const seen=[];
 const t=renderTest(()=>{
   effect(()=>seen.push([{width:Window.innerWidth,height:Window.innerHeight,scale:Window.devicePixelRatio},Window.safeArea.bottom,Window.keyboard.height,Window.keyboard.durationMs,Window.systemColorScheme,Window.highContrast,Window.maxFps]));
   return View({});
 });
 t.setWindow({innerWidth:844,innerHeight:390,devicePixelRatio:3,highContrast:true,maxFps:120,colorScheme:'dark',
   safeArea:{top:0,right:44,bottom:34,left:44},keyboard:{height:336,visible:true,durationMs:250,curve:7}});
 assert.equal(seen.length,2);
 assert.deepEqual(seen[1],[{width:844,height:390,scale:3},34,336,250,'dark',true,120]);
 t.dispose();
});

test('pointer tracks a single window and independently reports precision and hover',()=>{
 const seen=[];
 const app=renderTest(()=>{effect(()=>seen.push(Window.pointer));return View({})},{window:{primaryPointer:'coarse',canHover:false}});
 app.setWindow({canHover:true});
 app.setWindow({primaryPointer:'fine'});
 app.setWindow({primaryPointer:'none',canHover:false});
 assert.deepEqual(seen,[
  {kind:'coarse',coarse:true,hover:false},{kind:'coarse',coarse:true,hover:true},
  {kind:'fine',coarse:false,hover:true},{kind:'none',coarse:false,hover:false},
 ]);
 app.dispose();
});
test('web pointer media changes are live and detached with the last root',()=>{
 const doc=new Document(), queries=new Map(), seen=[];
 const media=q=>{if(!queries.has(q))queries.set(q,events({matches:false}));return queries.get(q)};
 const coarse=media('(pointer: coarse)'), fine=media('(pointer: fine)'), hover=media('(hover: hover)');
 coarse.matches=true;
 doc.defaultView=events({matchMedia:media});
 const app=render(()=>{effect(()=>seen.push(Window.pointer));return View({})},doc.body);
 assert.equal(seen.at(-1).coarse,true);
 coarse.matches=false;coarse.emit('change');assert.equal(seen.at(-1).kind,'none');
 fine.matches=true;fine.emit('change');assert.equal(seen.at(-1).kind,'fine');
 hover.matches=true;hover.emit('change');assert.equal(seen.at(-1).hover,true);
 app.dispose();
 for(const query of [coarse,fine,hover])assert.equal(query.listeners.get('change').size,0);
});

test('Web patches only changed tokens and removes reset variables at the lexical boundary',()=>{
 const doc=new Document(),primary=signal('red'),fixed=signal(true),writes=[];
 let node;
 const app=render(()=>Theme.Provider({
   get value(){return {colors:{primary:primary.value,fg:'white'}}},
   children:Theme.Provider({
     get value(){return fixed.value?{colors:{primary:'green'}}:{}},
     children:View({ref:n=>node=n}),
   }),
 }),doc.body);
 const inner=node.parentNode,outer=inner.parentNode;
 assert.equal(inner.style['--color-primary'],'green');
 assert.equal(inner.style['--color-fg'],undefined);
 for(const layer of [inner,outer]){
   layer.style.setProperty=(k,v)=>{writes.push([k,v]);layer.style[k]=v};
   layer.style.removeProperty=k=>{writes.push([k]);delete layer.style[k]};
 }
 primary.value='blue';
 assert.deepEqual(writes,[['--color-primary','blue']]);
 assert.equal(inner.style['--color-primary'],'green');
 fixed.value=false;
 assert.deepEqual(writes,[['--color-primary','blue'],['--color-primary']]);
 assert.equal(inner.style['--color-primary'],undefined);
 assert.equal(outer.style['--color-primary'],'blue');
 assert.equal(node.parentNode,inner);
 app.dispose();
});

test('web: a zoom is not a keyboard, and a keyboard under a zoom still counts', () => {
  const doc = new Document(); events(doc);
  const visual = events({ width: 400, height: 300, offsetTop: 0, scale: 2 }), seen = [];
  doc.defaultView = events({ innerWidth: 800, innerHeight: 600, visualViewport: visual, requestAnimationFrame: fn => { fn(0); return 1; } });
  const app = render(() => { effect(() => seen.push(Window.keyboard.height)); return View({}); }, doc.body);
  assert.equal(seen.at(-1), 0);
  visual.height = 200; visual.offsetTop = 50; visual.emit('resize');
  assert.equal(seen.at(-1), 200);
  visual.scale = 1; visual.emit('resize');
  assert.equal(seen.at(-1), 350);
  app.dispose();
});
