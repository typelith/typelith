// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import {signal,effect,defer,batch,Scope} from '../../dist/signals/index.js';
import {tracked} from '../../dist/signals/tracked.js';
import * as UI from '../../dist/index.js';
import {Button} from '../../../lapis-primitives/dist/components/button.js';
import {jsx,jsxs,Fragment} from '../../dist/jsx-runtime.js';
import {renderTest} from '../../dist/testing.js';
import {TestingHost} from '../../dist/host/testing/testing.js';
import {renderHost,expression} from '../../dist/runtime/runtime.js';
const {Show,Else,For,Switch,Match,Portal,ErrorBoundary,createContext,ref}=UI;
const text=read=>jsx(Fragment,{get children(){return read();}});

test('API, mount, fine grained text/attribute updates, class preserves instances, disposal',()=>{
 assert.deepEqual(Object.keys(UI).sort(),['onMount','VirtualList','RecycleList','Theme','Window','PlatformError','Await','View','Text','Image','Icon','Input','TextArea','Scroll','Link','exit','drag','swipe','pinch','Context','Else','ErrorBoundary','For','Match','Portal','portal','NavigationStack','NavigationEntries','Single','Sheet','ListDetail','Show','Suspense','Switch','createContext','ref','refresh','render','setLanguage','cls','variants','Presence',
  'ResizeObserver','charset','mask','maxLength','singleLine','letterCase',
  'requestAnimationFrame','cancelAnimationFrame',
  // A1: asset handles' variant selection and their Web sources
  'a11y','attachments','back','avoidKeyboard','contextMenu','focusWithin','press',
  'Path','path','PathBuilder','Gradient','linearGradient','radialGradient',
  // LH-2 / LH-5: haptic feedback and the native menu bar
  'haptic','supportsHaptic','setMenuBar','supportsMenuBar',
  // Rust flowchart (Sugiyama) and TeX layout for the editor's diagram and math views
  'layoutFlowchart','layoutLatex'].sort());
 const count=signal(0),inactive=signal(false),cls=signal('a');let runs=0,clean=0;
 function App(){runs++;defer(()=>clean++);return jsxs('view',{get class(){return cls.value;},use:[UI.a11y({get role(){return inactive.value ? "presentation" : undefined;}})],children:[jsx('text',{children:text(()=>count.value)}),false,null,undefined,true]});}
 const t=renderTest(()=>jsx(App,{})),node=t.find('view').element;
 assert.equal(t.find('text').text,'0');count.value=2;inactive.value=true;cls.value='b';
 assert.equal(t.find('view').element,node);assert.equal(node.attributes.get('role'),'presentation');assert.equal(node.attributes.get('class'),'b');assert.equal(runs,1);
 inactive.value=false;cls.value=undefined;assert.equal(node.attributes.has('class'),false);assert.equal(node.attributes.has('role'),false);
 t[Symbol.dispose]();count.value=9;assert.equal(clean,1);assert.equal(t.findAll('view').length,0);assert.throws(()=>t.find('view'),/found 0/);
});
test('Show mounts fallback, destroys branch, and resets ref; callback sees inserted tree',async()=>{
 const when=signal(false),box=ref(),observed=[];let cleaned=0;
 const t=renderTest(()=>jsx(Show,{get when(){return when.value;},children:[v=>{assert.equal(v.value,1);defer(()=>cleaned++);return jsx(Button,{ref:box,children:'yes'});},Else({children:jsx('text',{children:'off'})})]}));
 assert.equal(t.find('text').text,'off');when.value=1;assert.equal(box.value,t.find('button').element);when.value=false;await t.settle();assert.equal(box.value,undefined);assert.equal(cleaned,1);t.dispose();
 const host=new TestingHost();const detached=host.createElement('view');assert.throws(()=>host.measure(detached),/Cannot measure an unmounted element/);
 const app=renderHost(()=>jsx('view',{ref:el=>observed.push(el.getBoundingClientRect().width),children:jsx(Button,{ref:el=>assert.equal(host.connected(el.id),true)})}),host,0);
 assert.deepEqual(observed,[0]);app.dispose();
});
test('all refs in a mount commit in one batch after insertion, autofocus and ref cleanup',()=>{
 const a=ref(),b=ref(),states=[];
 const t=renderTest(()=>{effect(()=>states.push([!!a.value,!!b.value]));return jsxs('view',{children:[jsx(Button,{ref:a,autofocus:true}),jsx('input',{ref:b})]});});
 assert.deepEqual(states,[[false,false],[true,true]]);assert.equal(a.value.host.active,a.value.id);
 t.dispose();assert.equal(a.value,undefined);assert.equal(b.value,undefined);
});
test('onMount runs once untracked after refs and use commit, registers defer cleanup on component scope, and guards invalid scopes',()=>{
 assert.throws(()=>UI.onMount(()=>{}),/onMount requires a component or render scope/);
 using bare=new Scope();
 assert.throws(()=>bare.run(()=>UI.onMount(()=>{})),/onMount requires a render scope/);
 const dep=signal(10),show=signal(true),order=[];
 function Child(){
  const box=ref();
  UI.onMount(()=>{
   order.push(['mount',box.value!==undefined,dep.value]);
   defer(()=>order.push(['cleanup']));
  });
  return jsx('view',{ref:box,use:()=>order.push(['use',box.value!==undefined])});
 }
 const t=renderTest(()=>jsx(Show,{get when(){return show.value;},children:()=>jsx(Child,{})}));
 assert.deepEqual(order,[['use',true],['mount',true,10]]);
 dep.value=20;
 assert.equal(order.length,2,'signal read inside onMount is untracked');
 show.value=false;
 assert.deepEqual(order,[['use',true],['mount',true,10],['cleanup']]);
 t.dispose();
});
test('For tracked records replay sequentially, preserve outside nodes and move retained rows',()=>{
 const a={name:'a'},b={name:'b'},c={name:'c'},items=tracked.Array([a,b,c]);let made=0,dead=0;
 const t=renderTest(()=>Show({get when(){return items.length},children:[jsx(For,{each:items,children:(item,index)=>{made++;defer(()=>dead++);return jsx(Button,{children:text(()=>item.name+index.value)});}}),Else({children:jsx('text',{children:'empty'})})]}));
 const initial=t.findAll('button').map(n=>n.element);
 items.splice(1,1,{name:'x'});assert.equal(t.findAll('button')[0].element,initial[0]);assert.equal(t.findAll('button')[2].element,initial[2]);
 assert.equal(made,4);assert.equal(dead,1);
 items.reverse();assert.deepEqual(t.findAll('button').map(n=>n.text),['c0','x1','a2']);assert.equal(t.findAll('button')[2].element,initial[0]);assert.equal(made,4);
 batch(()=>{items.push({name:'d'});items.shift();items.unshift({name:'e'});});assert.deepEqual(t.findAll('button').map(n=>n.text),['e0','x1','a2','d3']);
 items.clear();assert.equal(t.find('text').text,'empty');t.dispose();assert.equal(dead,made);
});
test('For switches tracked sources and arrays, keys and duplicates, empty lists',()=>{
 const a={id:1},b={id:2},arr=signal([a,b]),other=tracked.Array([b]);
 const t=renderTest(()=>jsx(For,{get each(){return arr.value;},by:x=>x.id,children:(x,i)=>jsx('text',{children:text(()=>x.value.id+':'+i.value)})}));
 const first=t.findAll('text')[0].element;arr.value=[b,a,a];assert.equal(t.findAll('text')[1].element,first);
 arr.value=[{id:1}];assert.equal(t.find('text').element,first);arr.value=other;other.push(a);assert.equal(t.findAll('text').length,2);
 arr.value=[];other.push(a);assert.equal(t.findAll('text').length,0);t.dispose();
});
test('Context resolves late subtrees, nested providers and effect reruns',()=>{
 const theme=createContext('default'),value=signal('outer'),open=signal(false),tick=signal(0),seen=[];
 assert.equal(theme.value,'default');
 function Read(){effect(()=>{tick.value;seen.push(theme.value);});return jsx('text',{children:text(()=>theme.value)});}
 const t=renderTest(()=>jsx(theme.Provider,{get value(){return value.value;},children:jsx('view',{children:[jsx(Show,{get when(){return open.value;},children:jsx(Read,{})}),jsx(theme.Provider,{value:'inner',children:jsx(Read,{})})]})}));
 open.value=true;assert.deepEqual(t.findAll('text').map(n=>n.text),['outer','inner']);value.value='changed';tick.value++;
 assert.deepEqual(t.findAll('text').map(n=>n.text),['changed','inner']);assert.ok(seen.includes('changed'));t.dispose();assert.equal(theme.providers.size,0);
});
test('Switch first match, fallback, Portal roots and cleanup',()=>{
 const choice=signal(0);
 const t=renderTest(()=>jsx('view',{children:[jsx(Switch,{children:[jsx(Match,{get when(){return choice.value===1;},children:()=>jsx('text',{children:'one'})}),jsx(Match,{get when(){return choice.value>0;},children:jsx('text',{children:'other'})}),Else({children:jsx('text',{children:'none'})})]}),jsx(Portal,{children:jsx('input',{id:'overlay'})})]}));
 assert.equal(t.find('text').text,'none');choice.value=1;assert.equal(t.find('text').text,'one');choice.value=2;assert.equal(t.find('text').text,'other');

 const layer=t.find('input').element.parent;assert.equal(t.find('input').element.host.nodes[layer].parent,t.window.root.host.layers().hierarchy);t.dispose();assert.equal(t.findAll('input').length,0);
 assert.throws(()=>renderTest(()=>Match({when:true,children:'x'})),/direct child/);
 assert.throws(()=>renderTest(()=>Switch({children:'x'})),/only Match/);
 const single=renderTest(()=>Switch({children:Match({when:true,children:jsx('text',{children:'single'})})}));
 assert.equal(single.find('text').text,'single');single.dispose();
 const host=new TestingHost(),target=host.createElement('view');host.insert(0,target,null);
 const app=renderHost(()=>Portal({target:host.element(target),children:jsx('text',{children:'portal'})}),host,0);assert.equal(host.text(target),'portal');app.dispose();assert.equal(host.text(target),'');
 assert.throws(()=>host.target(new TestingHost().element(0)),/another host/);
});
test('events bubble with real currentTarget, stopPropagation, handler batches, on props snapshot',()=>{
 const n=signal(0),handler=signal(undefined),order=[],observed=[];
 const t=renderTest(()=>{effect(()=>observed.push(n.value));return jsx('view',{onClick:e=>{order.push(['parent',e.currentTarget.kind,e.target.kind]);n.value=3;},children:jsx(Button,{get onClick(){return handler.value??(e=>{order.push(['child',e.currentTarget.kind]);n.value=1;n.value=2;});}})});});
 handler.value=()=>{throw Error('must not install');};t.find('button').click();
 assert.deepEqual(observed,[0,2,3]);assert.deepEqual(order,[['child','view'],['parent','view','view']],'the headless Button is a view');t.dispose();
 const stopped=renderTest(()=>jsx('view',{onClick:()=>assert.fail(),children:jsx(Button,{onClick:e=>e.stopPropagation()})}));stopped.find('button').click();stopped.dispose();
});
test('controlled input, defaults, preventDefault, keyboard, focus, wheel and methods',()=>{
 const value=signal(''),changes=[],events=[];
 const t=renderTest(()=>jsx('view',{children:[jsx('input',{id:'edit',use:[UI.a11y({label:'edit'})],get value(){return value.value;},maxLength:3,onInput:e=>{value.value=e.currentTarget.value;changes.push(e.data);},onChange:e=>events.push(e.type),onKeyDown:e=>{if(e.key==='x')e.preventDefault();},onFocus:e=>events.push(e.type),onBlur:e=>events.push(e.type)}),jsx(Button,{id:'next'}),jsx('scroll',{onScroll:e=>events.push(e.type)})]}));
 const input=t.find('input',{id:'edit',label:'edit'});input.focus();input.type('abxcdef');assert.equal(value.value,'abc');assert.deepEqual(changes,['a','b','c']);input.key('Tab');input.blur();
 const scroll=t.find('scroll');scroll.scroll(5);scroll.element.scrollTo({top:8});scroll.element.scrollIntoView();scroll.element.setPointerCapture(1);assert.equal(scroll.element.hasPointerCapture(1),true);scroll.element.releasePointerCapture(1);assert.equal(scroll.element.hasPointerCapture(1),false);
 assert.ok(events.includes('change'));assert.ok(events.includes('blur'));assert.ok(events.includes('scroll'));t.dispose();
 const blocked=renderTest(()=>jsx('scroll',{onWheel:e=>e.preventDefault(),children:jsx(Button,{disabled:true,onClick:()=>assert.fail()})}));blocked.find('scroll').scroll(8);assert.equal(blocked.find('scroll').element.scrollTop,0);blocked.find('button').click();blocked.find('button').key('x');blocked.dispose();
});
test('ErrorBoundary catches component and effect failures, resets and disposes failed refs',()=>{
 const bad=signal(false),box=ref();let reset,mounts=0;
 function Risk(){mounts++;effect(()=>{if(bad.value)throw Error('boom');});return jsx(Button,{ref:box,children:'ok'});}
 const t=renderTest(()=>jsx(ErrorBoundary,{fallback:(error,retry)=>{reset=retry;return jsx('text',{children:error.message});},children:jsx(Risk,{})}));
 bad.value=true;assert.equal(t.find('text').text,'boom');assert.equal(box.value,undefined);bad.value=false;reset();assert.equal(t.find('button').text,'ok');assert.equal(mounts,2);t.dispose();
 const initial=renderTest(()=>ErrorBoundary({fallback:()=>jsx('text',{children:'caught'}),children:jsx(()=>{throw undefined;},{})}));assert.equal(initial.find('text').text,'caught');initial.dispose();
});
test('expression handles changing child kinds and identical values; testing utilities',()=>{
 const x=signal('a');const t=renderTest(()=>expression(()=>x.value));x.value=3;x.value=jsx('text',{children:'node'});assert.equal(t.find('text').text,'node');x.value=null;x.value=undefined;t.dispose();
 const host=new TestingHost();host.requestFrame(t=>assert.equal(t,0));const node=host.createElement('view');host.insert(0,node,null);assert.equal(host.measure(node).toJSON().width,0);host.setAttribute(node,'value',null);host.remove(node);host.dispose();
});
test('For initial indices and subscription survive an each getter rerun with the same collection',()=>{
 const items=tracked.Array(['a','b']),tick=signal(0),initial=[];
 const t=renderTest(()=>For({get each(){tick.value;return items;},children:(item,index)=>{initial.push(index.value);return jsx('text',{children:item});}}));
 assert.deepEqual(initial,[0,1]);tick.value++;items.push('c');assert.equal(t.findAll('text').length,3);assert.deepEqual(initial,[0,1,2]);t.dispose();
});
test('Switch keeps the active branch when its predicate remains true',()=>{
 const n=signal(1);let runs=0;
 const t=renderTest(()=>jsx(Switch,{get children(){return [jsx(Match,{get when(){return n.value>0;},children:()=>{runs++;return jsx('text',{children:'yes'});}})];}}));
 const first=t.find('text').element;n.value=2;assert.equal(t.find('text').element,first);assert.equal(runs,1);t.dispose();
});
test('testing events expose DOM bubbling/cancelability, logical key codes and focus relatedTarget',()=>{
 const host=new TestingHost(),a=host.createElement('input'),b=host.createElement('button');host.insert(0,a,null);host.insert(0,b,null);
 assert.equal(host.fire(a,'focus').bubbles,false);const input=host.fire(a,'input');input.preventDefault();assert.equal(input.defaultPrevented,false);
 const down=host.fire(a,'pointerdown');assert.equal(down.buttons,1);down.preventDefault();assert.equal(down.defaultPrevented,true);
 assert.equal(host.fire(a,'keydown','a').code,'KeyA');assert.equal(host.fire(a,'keydown','3').code,'Digit3');assert.equal(host.fire(a,'keydown','Tab').code,'Tab');
 const related=[];host.listen(a,'blur',e=>related.push(e.relatedTarget));host.listen(b,'focus',e=>related.push(e.relatedTarget));host.element(a).focus();host.element(b).focus();assert.deepEqual(related,[host.element(b),host.element(a)]);host.dispose();
});

test('ARIA boolean attributes retain true/false instead of HTML presence semantics',()=>{
 const checked=signal(false);
 const t=renderTest(()=>jsx('view',{htmlAttributes:[['aria-checked',()=>checked.value],['data-active',()=>checked.value]]}));
 const node=t.find('view').element;
 assert.equal(node.attributes.get('aria-checked'),'false');assert.equal(node.attributes.has('data-active'),false);
 checked.value=true;assert.equal(node.attributes.get('aria-checked'),'true');assert.equal(node.attributes.get('data-active'),'');t.dispose();
});
test("'@lapisui/core/bridge' carries the low-level APIs the primitives and the UI library build on", async () => {
  const bridge = await import('../../dist/bridge.js');
  assert.deepEqual(Object.keys(bridge).sort(), ['lazyChild','elementPart','elementChildren','elementKind','setAttribute','hitThrough','anchorElement','anchorArrow','scrollLimit','translateX','tabOrder','interaction','sessionService','consumePointer','expression','childText','isElementMounted','isElementConnected','RetainedSlot','bindBack','parsePlacement','motionValue','boundToWindow','inWindow','describe','setLanguage'].sort());
  for (const name of ['lazyChild','setAttribute','interaction','isElementMounted','isElementConnected','RetainedSlot','bindBack','parsePlacement','motionValue']) assert.equal(name in UI, false, name);
});
