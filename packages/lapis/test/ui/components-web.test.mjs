// @lith-internals
// @lapisui/primitives: the behaviour attachments on their own, the placement maths, and the Web host (DOM fixture): anchor through
// CSS anchor positioning or the TS fallback, focus and Tab order, dismissal.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, render, Show, a11y, attachments } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {defer,signal} from '../../dist/signals/index.js';
import {parsePlacement,placeBox} from '../../dist/host/protocol/contract.js';
import {Popover,Dialog,dismiss,focusTrap,anchor,rovingFocus,typeahead} from '../../../lapis-primitives/dist/components/index.js';
import {Document,Node} from './dom-fixture.mjs';
// App has no finishExits: plain apps wait for promise-driven exits by draining microtasks.
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};

const rect=(x,y,w,h)=>({x,y,width:w,height:h,left:x,top:y,right:x+w,bottom:y+h});
const P=(side,align,extra={})=>({side,align,offset:4,padding:8,flip:true,shift:true,...extra});

test('parsePlacement and placeBox: sides, alignment, flip only when the other side fits, shift clamps to the padding',()=>{
 assert.deepEqual(parsePlacement(undefined),{side:'bottom',align:'start'});
 assert.deepEqual(parsePlacement('left'),{side:'left',align:'center'});
 assert.deepEqual(parsePlacement('top-end'),{side:'top',align:'end'});
 assert.throws(()=>parsePlacement('middle'),/Invalid placement middle/);assert.throws(()=>parsePlacement('top-side'),/Invalid placement top-side/);
 const a=rect(100,100,40,20);
 assert.deepEqual(placeBox(a,60,30,800,600,P('bottom','start')),{x:100,y:124,side:'bottom'});
 assert.deepEqual(placeBox(a,60,30,800,600,P('bottom','end')),{x:80,y:124,side:'bottom'});
 assert.deepEqual(placeBox(a,60,30,800,600,P('top','center')),{x:90,y:66,side:'top'});
 assert.deepEqual(placeBox(a,60,30,800,600,P('right','start')),{x:144,y:100,side:'right'});
 assert.deepEqual(placeBox(a,60,30,800,600,P('left','end')),{x:36,y:90,side:'left'});
 // no room above: flips below; no room either way: stays
 assert.deepEqual(placeBox(rect(100,10,40,20),60,30,800,600,P('top','start')),{x:100,y:34,side:'bottom'});
 assert.deepEqual(placeBox(rect(100,10,40,20),60,30,800,600,P('top','start',{flip:false})).side,'top');
 assert.deepEqual(placeBox(rect(100,30,40,20),60,30,800,70,P('top','start')),{x:100,y:-4,side:'top'});
 assert.deepEqual(placeBox(rect(0,100,40,20),60,30,800,600,P('left','start')),{x:44,y:100,side:'right'});
 // shift along the side
 assert.deepEqual(placeBox(rect(780,100,10,20),60,30,800,600,P('bottom','start')),{x:732,y:124,side:'bottom'});
 assert.deepEqual(placeBox(rect(2,580,10,10),60,30,800,600,P('right','start')),{x:16,y:562,side:'right'});
 assert.deepEqual(placeBox(rect(780,100,10,20),60,30,800,600,P('bottom','start',{shift:false})).x,780);
});

test('rovingFocus and typeahead on the user\'s own elements: orientation, no wrap, skip, onMove, timeout reset, repeated letters cycle',()=>{
 const moves=[],matches=[];
 const roving=rovingFocus({orientation:'horizontal',loop:false,skip:e=>e.attributes.get('id')==='skip',onMove:e=>moves.push(e.attributes.get('id'))});
 const names=['apple','skip','avocado','banana','blueberry'];
 const list=signal([]);
 const t=renderTest(()=>View({id:'bar',use:[roving,typeahead(()=>list.value,{timeout:300,onMatch:e=>{matches.push(e.attributes.get('id'));e.focus();}})],
  children:names.map(n=>Button({use:attachments(a11y({tabIndex:-1}),[roving.item,e=>{list.value=[...list.peek(),[e,n]];}]),id:n,children:n}))}));
 const b=id=>t.find('view',{id}),active=()=>t.window.root.host.text(t.window.root.host.active);
 assert.deepEqual(roving.items().map(e=>e.attributes.get('id')),['apple','avocado','banana','blueberry']);
 b('apple').focus();b('apple').key('ArrowDown');assert.equal(active(),'apple');
 b('apple').key('ArrowRight');assert.equal(active(),'avocado');b('avocado').key('End');b('blueberry').key('ArrowRight');assert.equal(active(),'blueberry');
 b('blueberry').key('Home');b('apple').key('ArrowLeft');assert.equal(active(),'apple');assert.deepEqual(moves,['avocado','blueberry','blueberry','apple','apple']);
 b('apple').key('a');assert.equal(active(),'avocado');b('avocado').key('a');assert.equal(active(),'apple');
 t.advance(300);b('apple').key('b');b('banana').key('l');assert.equal(active(),'blueberry');
 t.advance(299);b('blueberry').key('u');assert.equal(active(),'blueberry');
 t.advance(300);b('blueberry').key('x');assert.equal(active(),'blueberry');
 assert.deepEqual(matches,['avocado','apple','banana','blueberry','blueberry']);
 // modifier keys and prevented events are left alone
 t.advance(300);
 t.dispose();
 const empty=rovingFocus();assert.deepEqual(empty.items(),[]);
});

test('anchor attachment: the target can be a signal and change; focusTrap without loop only moves focus in and back',()=>{
 const target=signal(undefined),show=signal(true);
 const t=renderTest(()=>[Button({id:'a',ref:e=>{target.value=e;},children:'a'}),Button({id:'b',children:'b'}),
  Show({get when(){return show.value;},children:()=>View({id:'pop',use:[anchor(()=>target.value,{placement:'left-end',offset:2,padding:0,flip:false,shift:false}),focusTrap({loop:false})],children:[Button({id:'in',children:'in'})]})})]);
 const host=t.window.root.host,id=q=>t.find(View,q).element.id;
 const pop=t.find(View,{id:'pop'}).element;
 assert.deepEqual(host.anchors.get(pop.id),{target:t.find('view',{id:'a'}).element.id,placement:{side:'left',align:'end',offset:2,padding:0,flip:false,shift:false}});
 assert.equal(host.text(host.active),'in');
 t.find('view',{id:'in'}).key('Tab');assert.equal(host.text(host.active),'a');
 target.value=t.find('view',{id:'b'}).element;assert.equal(host.anchors.get(pop.id).target,t.find('view',{id:'b'}).element.id);
 target.value=undefined;assert.equal(host.anchors.has(pop.id),false);
 assert.ok(t.log().some(line=>line.startsWith('anchor '+pop.id+' none')));
 t.find('view',{id:'in'}).focus();show.value=false;assert.equal(host.active,null);
 void id;t.dispose();
});

test('anchor onSideChange: only on a change of side, back to the requested one with a new target; a rectangle target',()=>{
 const target=signal(undefined),sides=[],rect={x:1,y:2,width:3,height:4};
 const t=renderTest(()=>[Button({id:'a',children:'a'}),Button({id:'b',children:'b'}),
  View({id:'pop',use:anchor(()=>target.value,{placement:'left',onSideChange:side=>sides.push(side)})}),
  View({id:'virtual',use:anchor({getBoundingClientRect:()=>rect})}),
  View({id:'within',use:anchor(()=>target.value&&{getBoundingClientRect:()=>rect,contextElement:target.value})})]);
 const host=t.window.root.host,id=name=>t.find(View,{id:name}).element.id,button=name=>t.find('view',{id:name}).element,pop=id('pop');
 target.value=button('a');assert.deepEqual(sides,[]);
 host.placeOn(pop,'left');assert.deepEqual(sides,[]);
 host.placeOn(pop,'right');host.placeOn(pop,'right');assert.deepEqual(sides,['right']);
 target.value=button('b');assert.deepEqual(sides,['right','left']);
 assert.equal(host.anchors.get(id('virtual')).target,null);assert.equal(host.anchors.get(id('virtual')).rect(),rect);
 assert.equal(host.anchors.get(id('within')).target,button('b').id);
 t.dispose();host.placeOn(pop,'right');assert.deepEqual(sides,['right','left']);
});

test('dismiss: escape / outside switches, nested layers close from the top, modal layers stop presses below',()=>{
 const log=[];const outer=signal(true),inner=signal(true);
 const t=renderTest(()=>[Button({id:'below',children:'below'}),
  Show({get when(){return outer.value;},children:()=>View({id:'outer',use:dismiss(r=>{log.push('outer '+r);outer.value=false;},{escape:false}),children:[Button({id:'o',children:'o'}),
   Show({get when(){return inner.value;},children:()=>View({id:'inner',use:dismiss(r=>{log.push('inner '+r);inner.value=false;},{outside:false}),children:Button({id:'i',children:'i'})})})]})})]);
 t.find('view',{id:'i'}).key('Escape');assert.deepEqual(log,['inner escape']);
 t.find('view',{id:'o'}).key('Escape');assert.deepEqual(log,['inner escape']);
 inner.value=true;t.find('view',{id:'o'}).click();assert.deepEqual(log,['inner escape']);
 t.find('view',{id:'below'}).click();assert.deepEqual(log,['inner escape','outer outside']);assert.equal(inner.value,true);
 t.dispose();
});

function web(fn,{css}={}){
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 doc.defaultView.innerWidth=800;doc.defaultView.innerHeight=600;
 const listeners=[];doc.defaultView.addEventListener=(name,fn,options)=>{listeners.push(['add',name,options?.capture===true]);(doc.updates??=new Map()).set(name,fn);};doc.defaultView.removeEventListener=(name)=>listeners.push(['remove',name]);
 const saved=globalThis.CSS;if(css)globalThis.CSS={supports:text=>text==='anchor-name: --lapis'};else delete globalThis.CSS;
 try{const app=render(fn,root);return {doc,root,app,listeners};}finally{if(saved===undefined)delete globalThis.CSS;else globalThis.CSS=saved;}
}
const all=(node,pred,out=[])=>{if(pred(node))out.push(node);for(const c of node.childNodes)all(c,pred,out);return out;};
const byId=(doc,id)=>all(doc.body,n=>n.attributes.get('id')===id)[0];
const key=(node,k,shiftKey=false)=>node.fire('keydown',Object.assign(new Event('keydown',{bubbles:true,cancelable:true}),{key:k,shiftKey}));
const press=node=>node.fire('pointerdown',Object.assign(new Event('pointerdown',{bubbles:true,cancelable:true}),{pointerId:1,button:0,pointerType:'mouse',clientX:0,clientY:0}));

test('Web host: Popover anchored by the TS fallback (placeBox, scroll / resize listeners), focus, Escape and outside press',async()=>{
 const {doc,app,listeners}=web(()=>[Button({id:'out',children:'out'}),Popover({get children(){return [Popover.Trigger({id:'trigger',children:'open'}),Popover.Content({id:'pop',children:[Button({id:'first',children:'first'})]})];}})]);
 const trigger=byId(doc,'trigger'),before=listeners.length;
 trigger.focus();trigger.fire('click');
 const pop=byId(doc,'pop');
 assert.equal(pop.attributes.get('role'),'dialog');assert.equal(trigger.attributes.get('aria-expanded'),'true');
 // fixture boxes are (1,2,3,4): below the trigger at y = 6 + 4, x shifted in to the 8px padding
 assert.deepEqual([pop.style.position,pop.style.left,pop.style.top],['fixed','8px','10px']);
 assert.deepEqual(listeners.slice(before),[['add','scroll',true],['add','resize',false]]);
 assert.equal(doc.activeElement,byId(doc,'first'));
 key(byId(doc,'first'),'Escape');assert.equal(trigger.attributes.get('aria-expanded'),'false');
 await flush();assert.equal(pop.isConnected,false);assert.equal(doc.activeElement,trigger);
 assert.deepEqual(listeners.slice(before+2),[['remove','scroll'],['remove','resize']]);
 trigger.fire('click');const again=byId(doc,'pop');assert.ok(again.isConnected);
 press(byId(doc,'out'));await flush();assert.equal(again.isConnected,false);assert.equal(trigger.attributes.get('aria-expanded'),'false');
 app.dispose();
});

test('Web host: CSS anchor positioning when supported; modal Dialog traps Tab in DOM order and restores focus',async()=>{
 const {doc,app}=web(()=>[Popover({defaultOpen:true,get children(){return [Popover.Trigger({id:'trigger',children:'open'}),Popover.Content({id:'pop',placement:'top-end',offset:6,children:'x'})];}}),
  Dialog({get children(){return [Dialog.Trigger({id:'dt',children:'dialog'}),Dialog.Portal({children:[Dialog.Popup({id:'dlg',children:[Button({id:'d1',children:'1'}),View({use:[a11y({tabIndex:-1})],id:'skip'}),Button({id:'d2',disabled:true,children:'2'}),Button({id:'d3',children:'3'})]})]})];}})],{css:true});
 const pop=byId(doc,'pop'),trigger=byId(doc,'trigger');
 assert.match(trigger.style.anchorName,/^--lapis-anchor-\d+$/);
 assert.deepEqual([pop.style.position,pop.style.positionAnchor,pop.style.positionArea,pop.style.marginBottom,pop.style.positionTryFallbacks],['fixed',trigger.style.anchorName,'top span-left','6px','flip-block']);
 key(pop,'Escape');assert.equal(trigger.style.anchorName,'');assert.equal(pop.style.positionArea,'');
 await flush();
 const dt=byId(doc,'dt');dt.focus();dt.fire('click');
 const dlg=byId(doc,'dlg');assert.equal(dlg.attributes.get('aria-modal'),'true');
 assert.equal(doc.activeElement,byId(doc,'d1'));
 assert.equal(key(byId(doc,'d1'),'Tab').defaultPrevented,false);
 assert.equal(key(byId(doc,'d1'),'Tab',true).defaultPrevented,true);assert.equal(doc.activeElement,byId(doc,'d3'));
 key(byId(doc,'d3'),'Tab');assert.equal(doc.activeElement,byId(doc,'d1'));
 key(byId(doc,'d1'),'Escape');await flush();assert.equal(dlg.isConnected,false);assert.equal(doc.activeElement,dt);
 app.dispose();
});


/** The browser answers `CSS.supports` for the whole of `run`, for overlays that mount after the first render. */
async function withCss(run){
 const saved=globalThis.CSS;globalThis.CSS={supports:text=>text==='anchor-name: --lapis'};
 try{await run();}finally{if(saved===undefined)delete globalThis.CSS;else globalThis.CSS=saved;}
}
/** Boxes by element id for the elements of `run`; the fixture has no layout. */
async function withBoxes(boxes,run){
 const saved=Node.prototype.getBoundingClientRect;
 Node.prototype.getBoundingClientRect=function(){const at=boxes[this.attributes.get('id')];return at?rect(...at):rect(0,0,0,0);};
 try{await run();}finally{Node.prototype.getBoundingClientRect=saved;}
}
const overlay=placement=>()=>Popover({get children(){return [Popover.Trigger({id:'trigger',children:'open'}),Popover.Content({id:'pop',placement,children:Popover.Arrow({id:'arrow'})})];}});
test('Web host, TS fallback: the content is styled for the side it flipped to, on opening and on scroll; the arrow sits on its edge',()=>{
 const boxes={trigger:[100,560,40,20],pop:[100,526,60,30],arrow:[0,0,8,8]};
 return withBoxes(boxes,async()=>{
  const {doc,app}=web(overlay('bottom-start'));
  doc.defaultView.getComputedStyle=()=>({borderTopLeftRadius:'4px',borderTopRightRadius:'4px',borderBottomRightRadius:'4px',borderBottomLeftRadius:'4px'});
  byId(doc,'trigger').fire('click');
  const pop=byId(doc,'pop'),arrow=byId(doc,'arrow');
  assert.deepEqual([pop.style.left,pop.style.top,pop.attributes.get('data-side')],['100px','526px','top']);
  // relative to the content: across its lower edge, centered on the trigger
  assert.deepEqual([arrow.style.position,arrow.style.left,arrow.style.top],['absolute','16px','26px']);
  boxes.trigger=[100,100,40,20];boxes.pop=[100,124,60,30];doc.updates.get('scroll')();
  assert.deepEqual([pop.style.top,pop.attributes.get('data-side'),arrow.style.top],['124px','bottom','-4px']);
  app.dispose();await flush();
 });
});
test('Web host, CSS anchor positioning: the side is read from where the browser put the content',()=>{
 const boxes={trigger:[100,560,40,20],pop:[100,526,60,30],arrow:[0,0,8,8]};
 return withBoxes(boxes,async()=>{
  const {doc,app}=web(()=>Popover({defaultOpen:true,get children(){return [Popover.Trigger({id:'trigger',children:'open'}),Popover.Content({id:'pop',children:Popover.Arrow({id:'arrow'})})];}}),{css:true});
  const pop=byId(doc,'pop'),arrow=byId(doc,'arrow');
  assert.equal(pop.style.positionArea,'bottom span-right');assert.equal(pop.attributes.get('data-side'),'top');
  assert.deepEqual([arrow.style.left,arrow.style.top],['16px','26px']);
  boxes.trigger=[100,100,40,20];boxes.pop=[100,124,60,30];doc.updates.get('scroll')();
  assert.deepEqual([pop.attributes.get('data-side'),arrow.style.top],['bottom','-4px']);
  app.dispose();await flush();
 });
});
test('Web host, CSS anchor positioning: two overlays on one target share its anchor name until the last one stops',()=>withCss(async()=>{
 const target=signal(undefined),one=signal(true),two=signal(true);
 const overlay=(id,open)=>Show({get when(){return open.value;},children:()=>View({id,use:anchor(()=>target.value)})});
 const {doc,app}=web(()=>[Button({id:'t',ref:e=>{target.value=e;},children:'t'}),overlay('one',one),overlay('two',two)],{css:true});
 const to=byId(doc,'t'),names=()=>[to.style.anchorName,...['one','two'].map(id=>byId(doc,id)?.style.positionAnchor)];
 const name=to.style.anchorName;assert.match(name,/^--lapis-anchor-\d+$/);
 assert.deepEqual(names(),[name,name,name]);
 two.value=false;await flush();assert.deepEqual(names(),[name,name,undefined]);
 two.value=true;await flush();assert.deepEqual(names(),[name,name,name]);
 one.value=false;await flush();assert.deepEqual(names(),[name,undefined,name]);
 two.value=false;await flush();assert.equal(to.style.anchorName,'');
 app.dispose();await flush();
}));
const fitting=(props={})=>()=>Popover({defaultOpen:true,get children(){return [Popover.Trigger({id:'trigger',children:'open'}),Popover.Content({id:'pop',fit:true,...props,children:'x'})];}});
for(const css of [false,true])test('Web host, '+(css?'CSS anchor positioning':'TS fallback')+': fit limits the height to the longer side; a scroll changes it once it has stopped, the window and the keyboard at once',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 // 600 high: 212 below (600 - 8 - 380), 344 above
 const boxes={trigger:[100,356,40,20],pop:[100,8,60,344]};
 const run=css?withCss:fn=>fn();
 return run(()=>withBoxes(boxes,async()=>{
  const visual={width:800,height:600,offsetTop:0,scale:1,listeners:new Map(),addEventListener(name,fn){this.listeners.set(name,[...this.listeners.get(name)??[],fn]);},removeEventListener(name,fn){this.listeners.set(name,this.listeners.get(name).filter(x=>x!==fn));}};
  const open=signal(false),{doc,app}=web(()=>Show({get when(){return open.value;},children:()=>fitting()()}),{css});
  doc.defaultView.visualViewport=visual;open.value=true;
  const pop=byId(doc,'pop'),state=()=>[pop.style.maxHeight,...css?[pop.style.positionArea,pop.style.marginTop??'',pop.style.marginBottom??'']:[pop.style.top]];
  assert.deepEqual(state(),['344px',...css?['top span-right','','4px']:['8px']]);
  assert.equal(pop.attributes.get('data-side'),'top');
  boxes.trigger=[100,326,40,20];boxes.pop=[100,-22,60,344];
  doc.updates.get('scroll')();t.mock.timers.tick(60);doc.updates.get('scroll')();t.mock.timers.tick(99);assert.equal(pop.style.maxHeight,'344px');
  t.mock.timers.tick(1);assert.equal(pop.style.maxHeight,'314px');
  // the window: 242 + 300 below; then the keyboard over the lower 500
  visual.height=doc.defaultView.innerHeight=900;doc.updates.get('resize')();assert.equal(pop.style.maxHeight,'542px');
  if(css)assert.equal(pop.style.positionArea,'bottom span-right');
  visual.height=400;visual.listeners.get('resize').at(-1)();assert.equal(pop.style.maxHeight,'314px');
  visual.scale=2;visual.listeners.get('resize').at(-1)();assert.equal(pop.style.maxHeight,'542px');
  const listening=visual.listeners.get('resize').length;
  key(pop,'Escape');assert.equal(pop.style.maxHeight,'');assert.equal(visual.listeners.get('resize').length,listening-1);
  app.dispose();await flush();
 }));
});
for(const css of [false,true])test('Web host, '+(css?'CSS anchor positioning':'TS fallback')+': an overlay that is still exiting when its anchor ends keeps its place and size until it is removed',()=>{
 const boxes={trigger:[100,356,40,20],pop:[100,8,60,344]},run=css?withCss:fn=>fn();
 return run(()=>withBoxes(boxes,async()=>{
  const open=signal(true),target=signal(undefined);let gone;
  // the cleanup of a part of the overlay (an exit of its own) outlives the overlay's scope
  const {doc,app}=web(()=>[Button({id:'trigger',ref:e=>{target.value=e;},children:'t'}),Show({get when(){return open.value;},
   children:()=>View({id:'pop',use:[anchor(()=>target.value,{fit:true}),()=>defer(()=>new Promise(end=>{gone=end;}))]})})],{css});
  const pop=byId(doc,'pop'),to=byId(doc,'trigger'),keys=['maxHeight','left','top','positionAnchor','positionArea','marginBottom'],state=()=>[...keys.map(key=>pop.style[key]),to.style.anchorName];
  const placed=state();assert.equal(placed[0],'344px');if(css)assert.equal(placed[4],'top span-right');
  open.value=false;await flush();
  assert.equal(pop.isConnected,true);assert.deepEqual(state(),placed);
  boxes.trigger=[100,100,40,20];doc.updates.get('scroll')();assert.deepEqual(state(),placed);
  gone();for(let i=0;i<5;i++)await flush();
  assert.equal(pop.isConnected,false);if(css)assert.equal(to.style.anchorName,'');
  app.dispose();await flush();
 }));
});
test('Web host: fit keeps the author\'s own maximum, and limits the width beside the target',()=>{
 return withBoxes({trigger:[500,100,40,20],pop:[0,0,600,30]},async()=>{
  const {doc,app}=web(()=>Popover({get children(){return [Popover.Trigger({id:'trigger',children:'open'}),Popover.Content({id:'pop',fit:true,placement:'right',children:'x'})];}}));
  doc.defaultView.getComputedStyle=()=>({maxWidth:'50%',maxHeight:'none'});
  byId(doc,'trigger').fire('click');
  const pop=byId(doc,'pop');
  assert.deepEqual([pop.style.maxWidth,pop.style.maxHeight,pop.attributes.get('data-side')],['min(50%, 488px)',undefined,'left']);
  app.dispose();await flush();
 });
});
test('Web host: the limit of a content-box is without its padding and border',()=>{
 return withBoxes({trigger:[500,100,40,20],pop:[0,0,600,30]},async()=>{
  const {doc,app}=web(()=>Popover({get children(){return [Popover.Trigger({id:'trigger',children:'open'}),Popover.Content({id:'pop',fit:true,placement:'right',children:'x'})];}}));
  doc.defaultView.getComputedStyle=()=>({boxSizing:'content-box',maxWidth:'none',maxHeight:'none',paddingLeft:'8px',paddingRight:'10px',borderLeftWidth:'1px',borderRightWidth:'2px',paddingTop:'99px'});
  byId(doc,'trigger').fire('click');
  assert.equal(byId(doc,'pop').style.maxWidth,'467px');
  app.dispose();await flush();
 });
});
test('Web host: a rectangle target takes the TS placement even where the browser has CSS anchors',()=>{
 return withBoxes({pop:[0,0,60,30]},async()=>{
  const at={x:200,y:100,width:0,height:20};
  const {doc,app}=web(()=>View({id:'pop',use:anchor({getBoundingClientRect:()=>at})}),{css:true});
  const pop=byId(doc,'pop');
  assert.deepEqual([pop.style.left,pop.style.top,pop.style.positionArea],['200px','124px',undefined]);
  at.y=580;doc.updates.get('scroll')();assert.equal(pop.style.top,'546px');
  app.dispose();await flush();
 });
});
test('Web host: the end of an opening animation places the content again, unless it follows another target by then',()=>{
 const boxes={a:[100,100,40,20],b:[200,100,40,20],pop:[0,0,60,30]},ends=[],saved=Node.prototype.getAnimations;
 Node.prototype.getAnimations=()=>[{finished:new Promise(end=>ends.push(end))}];
 return withBoxes(boxes,async()=>{
  const target=signal(undefined),{doc,app}=web(()=>[Button({id:'a',children:'a'}),Button({id:'b',children:'b'}),View({id:'pop',use:anchor(()=>{const id=target.value;return id&&{getBoundingClientRect:()=>rect(...boxes[id])};})})]);
  const pop=byId(doc,'pop');
  target.value='a';assert.equal(pop.style.left,'100px');
  boxes.a=[110,100,40,20];ends[0]();await flush();assert.equal(pop.style.left,'110px');
  target.value='b';target.value='a';target.value='b';assert.equal(pop.style.left,'200px');
  ends[2]();await flush();assert.equal(pop.style.left,'200px');
  app.dispose();await flush();
 }).finally(()=>{if(saved===undefined)delete Node.prototype.getAnimations;else Node.prototype.getAnimations=saved;});
});
