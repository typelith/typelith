// @lith-internals
// The host commands native built-in JSX lowers to, driven here directly on the testing host.
import test from 'node:test';
import assert from 'node:assert/strict';
import {hostElement,component,componentKeyed,setClassStyle,setAttr,attrEffect,attrNamed,attrList,setClass,classEffect,styleEffect,setStyleProp,styleObject,listen,ref,attach,autofocus,children,behaviors,srcEffect,scrollAxis} from '../../dist/dom/commands.js';
import {ELEMENT_KINDS,COMMAND_EVENT_NAMES,EVENT_PROPS,FIXED_ATTR_NAMES} from '../../dist/dom/command-ids.js';
import * as attrs from '../../dist/dom/attr-ids.js';
import {hostProps,mergeProps} from '../../dist/runtime/merge-props.js';
import {styleTable} from '../../dist/generated/style-table.js';
import {renderTest} from '../../dist/testing.js';
import {View,For,Text,Show,a11y} from '../../dist/index.js';
import {resetEventPropWarnings} from '../../dist/runtime/runtime.js';
import {motionValue} from '../../dist/motion.js';
import {signal,scope,bindingEffect,Scope} from '../../dist/signals/core.js';

const {attrId,ATTR_DATA_STATE,FIXED_ATTRS}=attrs;
const KIND=k=>ELEMENT_KINDS.indexOf(k),EV=e=>COMMAND_EVENT_NAMES.indexOf(e),SP=p=>Object.keys(styleTable).indexOf(p),A=n=>FIXED_ATTR_NAMES.indexOf(n);

test('tables: events and their JSX props line up, fixed attribute ids come first',()=>{
 assert.equal(COMMAND_EVENT_NAMES.length,EVENT_PROPS.length);
 assert.equal(EVENT_PROPS[EV('click')],'onClick');assert.equal(COMMAND_EVENT_NAMES.includes('longpress'),false,'recognised gestures are press() attachments, not events');
 assert.equal(FIXED_ATTRS,FIXED_ATTR_NAMES.length);
 const plain=s=>s.toLowerCase().replace(/[-_]/g,'');
 for(const [key,id] of Object.entries(attrs))if(key.startsWith('ATTR_'))assert.equal(plain(key.slice(5)),plain(FIXED_ATTR_NAMES[id]),key);
 assert.equal(attrId('data-state'),ATTR_DATA_STATE);
 assert.ok(attrId('data-pz-custom')>=FIXED_ATTRS);assert.equal(attrId('data-pz-custom'),attrId('data-pz-custom'));
});

test('bindingEffect: a run that tracks nothing keeps no registration; a tracked one reruns and is owned',()=>{
 const owner=scope(),s=signal(1),log=[];
 owner.run(()=>bindingEffect(()=>log.push('static')));
 assert.equal(owner.registrations,undefined);
 owner.run(()=>bindingEffect(()=>log.push('s'+s.value)));
 assert.notEqual(owner.registrations,undefined);
 s.value=2;assert.deepEqual(log,['static','s1','s2']);
 owner.dispose();s.value=3;assert.deepEqual(log,['static','s1','s2']);
});

test('hostElement: static and dynamic attributes, class, style, events, children, ref and use',()=>{
 const state=signal('open'),width=signal(10),tone=signal('p-1'),clicks=[],refs=[],attached=[];
 const t=renderTest(()=>hostElement(KIND('view'),n=>{
  setClass(n,'row');setAttr(n,A('role'),'group');setAttr(n,A('disabled'),false);setAttr(n,A('aria-hidden'),false);
  attrEffect(n,ATTR_DATA_STATE,()=>state.value);attrNamed(n,'data-pz',()=>7);attrList(n,[['data-part',()=>'x']]);
  styleEffect(n,SP('width'),()=>width.value);setStyleProp(n,SP('opacity'),0.5);
  listen(n,EV('click'),e=>clicks.push(e.type));ref(n,el=>refs.push(el));attach(n,()=>el=>attached.push(el));autofocus(n,undefined);
  children(n,[hostElement(KIND('text'),c=>{classEffect(c,()=>tone.value);children(c,'hi');})]);
 }));
 const view=t.find('view').element,text=t.find('text');
 assert.equal(view.attributes.get('class'),'row');assert.equal(view.attributes.get('role'),'group');
 assert.equal(view.attributes.has('disabled'),false);assert.equal(view.attributes.get('aria-hidden'),'false');
 assert.equal(view.attributes.get('data-state'),'open');assert.equal(view.attributes.get('data-pz'),'7');assert.equal(view.attributes.get('data-part'),'x');
 assert.equal(view.styles.width,10);assert.equal(view.styles.opacity,0.5);assert.equal(text.text,'hi');
 state.value='closed';width.value=20;tone.value='p-2';
 assert.equal(view.attributes.get('data-state'),'closed');assert.equal(view.styles.width,20);assert.equal(text.element.attributes.get('class'),'p-2');
 t.find('view').click();assert.deepEqual(clicks,['click']);
 assert.equal(refs.length,1);assert.equal(attached.length,1);assert.equal(refs[0],attached[0]);
 t.dispose();
});

test('styleObject binds the keys the object has had and keeps them across reruns',()=>{
 const style=signal({width:5});
 const t=renderTest(()=>hostElement(KIND('view'),n=>{styleObject(n,()=>style.value);behaviors(n);}));
 const view=t.find('view').element;
 assert.equal(view.styles.width,5);style.value={height:3};assert.equal(view.styles.width,undefined);assert.equal(view.styles.height,3);
 style.value={width:7,height:3};assert.equal(view.styles.width,7);
 t.dispose();
});

test('a link gets its default action from behaviors; a scroll axis without a MotionValue binds nothing',()=>{
 const followed=[];
 const t=renderTest(()=>hostElement(KIND('link'),n=>{setAttr(n,A('href'),'/next');listen(n,EV('click'),e=>followed.push('handler'));scrollAxis(n,0,()=>undefined,true);behaviors(n);children(n,'go');}));
 assert.equal(t.find('link').element.attributes.get('href'),'/next');
 t.find('link').click();assert.deepEqual(followed,['handler']);
 t.dispose();
});

test('image src goes through the host image source; href only on links',()=>{
 const t=renderTest(()=>[hostElement(KIND('image'),n=>srcEffect(n,()=>'data:image/png;base64,')),hostElement(KIND('view'),n=>setAttr(n,A('href'),'/x'))]);
 assert.equal(t.find('image').element.attributes.get('src'),'data:image/png;base64,');
 assert.equal(t.find('view').element.attributes.has('href'),false);
 t.dispose();
});

const countRegistrations=scope=>{let n=0;for(let r=scope.registrations;r!==undefined;r=r.previous)n++;return n;};
/** The registrations the root scope holds while `make()` is mounted; disposal must release all of them. */
const measureRegistrations=make=>{let owner;const t=renderTest(()=>{owner=Scope.current();const v=make();return v;});const live=countRegistrations(owner);t.dispose();assert.equal(countRegistrations(owner),0,'disposal must release 100% of registrations');return live;};

test('ratchet: hostElement static props add zero reactive effects, ElementView is capped, and For unmount leaves 0 registrations',()=>{
 const count=countRegistrations,measure=measureRegistrations;
 const element=measure(()=>View({use:[a11y({role:'note',label:'x'})],class:'p-1',onClick:()=>{}}));
 const commands=measure(()=>hostElement(KIND('view'),n=>{setClass(n,'p-1');setAttr(n,A('aria-label'),'x');setAttr(n,A('role'),'note');listen(n,EV('click'),()=>{});behaviors(n);}));
 const s=signal(1);
 const dynamic=measure(()=>hostElement(KIND('view'),n=>{setClass(n,'p-1');attrEffect(n,ATTR_DATA_STATE,()=>String(s.value));behaviors(n);}));
 // Upper-bound ratchet (never a lower bound!). ElementView binds through bindingEffect and one style binding, so the same
 // element costs what its host commands cost (was 152: one effect per style-table property, two scroll axes, ~25 attributes).
 assert.ok(element<=8,'ElementView registration count regressed above ceiling 8: '+element);
 // the same element as host commands (the a11y() attachment's scope is the one registration beyond `commands`)
 const sameCommands=measure(()=>hostElement(KIND('view'),n=>{setClass(n,'p-1');listen(n,EV('click'),()=>{});attach(n,()=>[a11y({role:'note',label:'x'})]);behaviors(n);}));
 assert.equal(element,sameCommands,'a static ElementView keeps no reactive effect, like its host commands');
 assert.ok(commands<=6,'static props add no reactive effect: '+commands);
 assert.equal(dynamic,commands+1,'one reactive prop adds exactly one registration');

 // Keyed <For> scaling & clean disposal across 200 items + full reverse reorder + clear:
 const rows=signal(Array.from({length:200},(_,i)=>({id:i,label:'row-'+i})));
 let rootOwner;
 const listApp=renderTest(()=>{
  rootOwner=Scope.current();
  return hostElement(KIND('view'),n=>children(n,[For({get each(){return rows.value;},by:r=>r.id,children:r=>hostElement(KIND('text'),c=>children(c,r.value.label))})]));
 });
 assert.equal(listApp.findAll('text').length,200);
 const beforeReorder=count(rootOwner);
 rows.value=[...rows.value].reverse();
 assert.equal(listApp.findAll('text').length,200);
 assert.equal(listApp.findAll('text')[0].text,'row-199');
 assert.equal(count(rootOwner),beforeReorder,'pure keyed reorder must not leak extra registrations');
 rows.value=[];
 assert.equal(listApp.findAll('text').length,0);
 listApp.dispose();
 assert.equal(count(rootOwner),0);
});

test('Web mergeProps: live getters, the last source with the key wins (explicit undefined overrides)',()=>{
 const s=signal(1);
 const m=mergeProps({a:1,b:2,d:4},{get a(){return s.value;}},{b:undefined,c:3});
 assert.equal(m.a,1);s.value=5;assert.equal(m.a,5);assert.equal(m.b,undefined);assert.equal(m.c,3);assert.equal(m.d,4);
 assert.deepEqual(Object.keys(m).sort(),['a','b','c','d']);
});

test('Web hostProps: only the element\'s own props, the last source that has a key wins, live getters',()=>{
 const s=signal('a');
 const p=hostProps('link',{value:'item',onSubmit:()=>{},'data-id':'x',get class(){return s.value;},disabled:true,role:'tab','aria-label':'Tab'},{disabled:undefined,'aria-checked':true});
 assert.deepEqual(Object.keys(p),['data-id','class','disabled','role','aria-label'],'value / onSubmit are not link props; Layer-0 role/aria-label pass through while composite aria-checked stays in a11y()');
 assert.equal(p.disabled,undefined,'an attribute after the spread wins even when undefined (as natively)');
 assert.equal(p.class,'a');s.value='b';assert.equal(p.class,'b');
 assert.equal(Object.hasOwn(hostProps('input',{value:'v'}),'value'),true);
 const h=hostProps('view',{htmlAttributes:[['data-test',()=>'x'],['data-on',()=>'ignored']]},{'data-on':false});
 assert.deepEqual([h['data-test'],h['data-on'],h.htmlAttributes],['x',false,undefined],'a direct call\'s htmlAttributes are its data-* props');
});

test('component: the build runs at the mount, in its own scope; the dev identity is the declaration, a string / number key joins it',()=>{
 const seen=[],owners=[];
 const view=component('decl',()=>{seen.push('built');owners.push(Scope.current());return hostElement(KIND('text'),n=>children(n,'c'));});
 assert.deepEqual(seen,[],'nothing runs before the mount');
 assert.equal(view.identity,'decl0:');
 assert.equal(component('',()=>undefined).identity,undefined,'release / ambiguous: no identity');
 const keyed=componentKeyed('row','a',k=>{seen.push('key '+k);return undefined;});
 assert.notEqual(keyed.identity,undefined);assert.notEqual(keyed.identity,componentKeyed('row','b',()=>undefined).identity);
 assert.equal(componentKeyed('row',()=>1,()=>undefined).identity,undefined,'a function key is no identity');
 const t=renderTest(()=>hostElement(KIND('view'),n=>children(n,[view,keyed])));
 assert.deepEqual(seen,['built','key a']);assert.equal(t.find('text').text,'c');
 assert.ok(owners[0] instanceof Scope);
 t.dispose();
});

test('setClassStyle: a host without style ids sets the literal class text',()=>{
 const t=renderTest(()=>hostElement(KIND('view'),n=>setClassStyle(n,'row',7)));
 assert.equal(t.find('view').element.attributes.get('class'),'row');
 t.dispose();
});

test('a static View keeps 0 effects; a dynamic style getter is 1 (validation folded into bindStyles), each dynamic prop one more',()=>{
 const bare=measureRegistrations(()=>View({children:'t'}));
 const staticView=measureRegistrations(()=>View({style:{width:5,opacity:0.5,paddingLeft:2},class:'p-1',id:'a','data-x':'1',disabled:false,children:'t'}));
 const staticText=measureRegistrations(()=>Text({style:{fontSize:12},children:'t'}));
 assert.equal(staticView-bare,0,'static <View> effects');assert.equal(staticText-bare,0,'static <Text> effects');
 const w=signal(1),c=signal('a');
 const styled=measureRegistrations(()=>View({get style(){return {width:w.value,height:2,opacity:0.5,paddingTop:1};},children:'t'}));
 assert.equal(styled-bare,1,'a style getter: one style binding (with key validation folded in), whatever its key count');
 const both=measureRegistrations(()=>View({get style(){return {width:w.value};},get class(){return c.value;},children:'t'}));
 assert.ok(both-bare<=8,'dynamic element effects: '+(both-bare));assert.equal(both-bare,2);
});

test('ElementView style writes keep table order, clear dropped keys, and update one getter key alone',()=>{
 const w=signal(10),style=signal({width:10,height:5});
 const t=renderTest(()=>View({get style(){return style.value;}}));
 const node=t.find('view').element;
 const writes=()=>t.log().filter(l=>l.startsWith('setStyleValue'));
 const inTableOrder=pairs=>pairs.sort((a,b)=>SP(a[0])-SP(b[0])).map(([p,v])=>'setStyleValue '+node.id+' '+p+' '+v);
 assert.deepEqual(writes(),inTableOrder([['height','5'],['width','10']]));
 const before=writes().length;
 style.value={opacity:0.5,width:10};
 assert.deepEqual(writes().slice(before),inTableOrder([['opacity','0.5'],['height','null']]),'height is cleared, opacity added, width unchanged');
 assert.equal(node.styles.width,10);assert.equal(node.styles.height,undefined);
 t.dispose();
 const g=renderTest(()=>View({style:{get width(){return w.value;},height:3}}));
 const gnode=g.find('view').element,n0=g.log().length;
 w.value=20;
 assert.deepEqual(g.log().slice(n0),['setStyleValue '+gnode.id+' width 20'],'only the getter key is written');
 g.dispose();
 assert.throws(()=>renderTest(()=>View({style:{width:1,bogus:2}})),/Unsupported style property bogus/);
});

test('a MotionValue in a style getter rebinds on a new object, stays bound otherwise, and unbinds at unmount',()=>{
 const mv=motionValue(0.25),other=signal(1),style=signal({opacity:mv,width:1});
 const t=renderTest(()=>View({get style(){return style.value;}}),{motion:'clock'});
 const node=t.find('view').element;
 assert.equal(node.styles.opacity,0.25);
 mv.set(0.5);assert.equal(node.styles.opacity,0.5);
 style.value={opacity:mv,width:2};mv.set(0.75);assert.equal(node.styles.opacity,0.75);assert.equal(node.styles.width,2);
 style.value={width:2};mv.set(0.1);assert.equal(node.styles.opacity,undefined,'a dropped MotionValue is unbound, and its last frame with it');
 // a value that replaces it stays; what its last frame was does not matter
 style.value={opacity:mv};style.value={opacity:0.1};mv.set(0.2);assert.equal(node.styles.opacity,0.1);
 t.dispose();
 const s=renderTest(()=>View({style:{opacity:mv,get width(){return other.value;}}}),{motion:'clock'});
 const snode=s.find('view').element;
 other.value=2;mv.set(0.3);assert.equal(snode.styles.opacity,0.3,'another key rerunning keeps the binding');assert.equal(snode.styles.width,2);
 s.dispose();mv.set(0.9);assert.equal(snode.styles.opacity,0.3,'unbound at unmount');
});

test('unmounting a subtree visits only that subtree, not every record of the app',()=>{
 // a counting getter on each sibling scope's parent: the old retire / discard walked every record's owner chain
 let reads=0;const open=signal(true),N=400;
 const Row=()=>{const scope=Scope.current(),parent=scope.parent;Object.defineProperty(scope,'parent',{get(){reads++;return parent;}});return hostElement(KIND('text'),n=>children(n,'r'));};
 const Small=()=>hostElement(KIND('view'),n=>children(n,[hostElement(KIND('text'),c=>children(c,'a')),hostElement(KIND('text'),c=>children(c,'b'))]));
 const t=renderTest(()=>hostElement(KIND('view'),n=>children(n,[Array.from({length:N},()=>component('',Row)),Show({get when(){return open.value;},children:()=>component('',Small)})])));
 assert.equal(t.findAll('text').length,N+2);
 reads=0;open.value=false;
 assert.equal(t.findAll('text').length,N);
 assert.equal(reads,0,'unmounting 3 records read the scope chain of '+reads+' unrelated records');
 open.value=true;assert.equal(t.findAll('text').length,N+2);
 t.dispose();assert.equal(t.findAll('text').length,0);
});

test('keyed For reuse is by key (first match in row order), NaN keys never match, wait mode keeps duplicates',()=>{
 const a={id:1},b={id:2},c={id:3},rows=signal([a,b,c]);
 const made=[];
 const t=renderTest(()=>hostElement(KIND('view'),n=>children(n,[For({get each(){return rows.value;},by:r=>r.id,children:r=>{made.push(r.value.id);return hostElement(KIND('text'),x=>children(x,'r'+r.value.id));}})])));
 const texts=()=>t.findAll('text').map(x=>x.text);
 rows.value=[c,b,a];assert.deepEqual(texts(),['r3','r2','r1']);assert.deepEqual(made,[1,2,3],'a pure reorder builds nothing');
 rows.value=[c,{id:2},a];assert.deepEqual(made,[1,2,3],'same key, another item: reuse the row');
 t.dispose();
 const nan=signal([NaN,1]),built=[];
 const u=renderTest(()=>hostElement(KIND('view'),n=>children(n,[For({get each(){return nan.value;},children:v=>{built.push(v);return hostElement(KIND('text'),x=>children(x,String(v)));}})])));
 nan.value=[1,NaN];assert.equal(built.length,3,'an unkeyed NaN item is never reused (=== semantics)');
 u.dispose();
 const x={id:'x'},dup=signal([x,x,b]),seen=[];
 const w=renderTest(()=>hostElement(KIND('view'),n=>children(n,[For({exitMode:'wait',get each(){return dup.value;},by:r=>r.id,children:r=>{seen.push(r.value.id);return hostElement(KIND('text'),y=>children(y,String(r.value.id)));}})])));
 assert.deepEqual(w.findAll('text').map(y=>y.text),['x','x','2']);
 dup.value=[b,x];
 return w.settle().then(()=>{assert.deepEqual(w.findAll('text').map(y=>y.text),['2','x']);assert.deepEqual(seen,['x','x',2],'kept rows are not rebuilt');w.dispose();});
});

test('style={fn()} evaluates fn() strictly once per update, and reactive event handler props warn once without subscribing',()=>{
 const s=signal(10);
 let webCalls=0,nativeCalls=0;
 const tWeb=renderTest(()=>View({get style(){webCalls++;return {width:s.value,height:s.value+1};}}));
 const tNat=renderTest(()=>hostElement(KIND('view'),n=>{styleObject(n,()=>{nativeCalls++;return {width:s.value,height:s.value+1};});behaviors(n);}));
 assert.equal(webCalls,1);assert.equal(nativeCalls,1);
 s.value=20;
 assert.equal(webCalls,2);assert.equal(nativeCalls,2);
 assert.equal(tWeb.find('view').element.styles.height,21);
 assert.equal(tNat.find('view').element.styles.height,21);
 tWeb.dispose();tNat.dispose();

 resetEventPropWarnings();
 const enabled=signal(true),warns=[],origWarn=console.warn;
 console.warn=(...args)=>warns.push(args.join(' '));
 try{
  const a=()=>{},b=()=>{};
  const e1=renderTest(()=>View({get onClick(){return enabled.value?a:b;}}));
  const e2=renderTest(()=>hostElement(KIND('view'),n=>{listen(n,EV('click'),enabled.value?a:b);behaviors(n);}));
  const e3=renderTest(()=>View({onClick:()=>{void enabled.value;}}));
  assert.equal(warns.length,1,'one-time warning for onClick reading a signal at mount');
  assert.match(warns[0],/onClick.*reactive signal/);
  enabled.value=false;
  assert.equal(warns.length,1,'no reactive re-run or repeated warning');
  e1.dispose();e2.dispose();e3.dispose();
 }finally{
  console.warn=origWarn;
  resetEventPropWarnings();
 }
});
