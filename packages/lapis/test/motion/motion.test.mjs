// @lith-internals
import {test} from 'node:test';
import assert from 'node:assert/strict';
import { View, Text, Image, Icon, Input, TextArea, Scroll, Path } from '../../dist/index.js';
import {motionValue, MotionValue, animate} from '../../dist/motion.js';
import {scope, signal, effect} from '../../dist/signals/index.js';
import {Show} from '../../dist/runtime/control.js';
import {renderHost} from '../../dist/runtime/runtime.js';
import {TestingHost} from '../../dist/host/testing/testing.js';
import {parseColor} from '../../dist/styling/color.js';
import {WebHost} from '../../dist/host/web/web.js';
import {Document} from '../ui/dom-fixture.mjs';
class Clock {
  time=0; frames=[];
  now(){return this.time;}
  requestFrame(fn){this.frames.push(fn);}
  advance(ms){this.time+=ms;const frames=this.frames;this.frames=[];for(const fn of frames)fn(this.time);}
  finish(){for(let i=0;i<2000&&this.frames.length;i++)this.advance(16);assert.equal(this.frames.length,0);}
}
const close=(a,b,tolerance=1e-5)=>assert.ok(Math.abs(a-b)<tolerance,`${a} ≈ ${b}`);
function mount(fn,options={}){const host=new TestingHost(),app=renderHost(fn,host,0,options);return {host,app,node:host.nodes.find(n=>n.kind==='view')};}
const settle=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};

test('motion values are observable, preserve target and settle cancellation',async()=>{
  const clock=new Clock(),value=motionValue(0,clock),observed=[];
  assert.ok(value instanceof MotionValue);
  const sub=value.subscribe(v=>observed.push(v));
  const done=value.animateTo(10,{duration:1,ease:'linear'});assert.equal(value.target(),10);assert.equal(value.peek(),0);
  clock.advance(500);close(value.value,5);
  const next=value.animateTo(20,{duration:1,ease:'linear'});await done;
  clock.advance(1000);await next;assert.equal(value.value,20);
  value.value=3;assert.equal(value.target(),3);assert.equal(value.peek(),3);sub.unsubscribe();
  const cancelled=value.animateTo(5);value.stop();await cancelled;clock.finish();assert.equal(value.value,3);
  value[Symbol.dispose]();assert.ok(observed.length>=4);
});
test('owner disposal stops values; default clock and no target errors are explicit',async()=>{
  const clock=new Clock(),owner=scope();let value;
  owner.run(()=>{value=motionValue(1,clock);});const done=value.animateTo(4);owner.dispose();await done;clock.finish();assert.equal(value.value,1);
  assert.throws(()=>value.animateTo(undefined),/needs a target/);
  assert.throws(()=>motionValue(NaN),/finite/);assert.throws(()=>{value.value=Infinity;},/finite/);
  const plain=motionValue(1);plain.value=2;assert.equal(plain.value,2);plain.dispose();
});
test('spring paths are frame-rate independent and support damping regimes and visual duration',async()=>{
  for(const damping of [0,10,20,40]){
    const a=new Clock(),b=new Clock(),x=motionValue(0,a),y=motionValue(0,b),spec={type:'spring',stiffness:100,mass:1,damping};
    x.animateTo(1,spec);y.animateTo(1,spec);a.advance(300);for(let i=0;i<30;i++)b.advance(10);close(x.value,y.value);
    if(damping){a.finish();b.finish();assert.equal(x.value,1);}else{x.stop();y.stop();}
  }
  for(const spec of [{type:'spring',visualDuration:.2,bounce:.2},{type:'spring',duration:.2},{stiffness:200},{damping:30},{mass:2}]){
    const clock=new Clock(),x=motionValue(0,clock);const p=x.animateTo(1,spec);clock.finish();await p;assert.equal(x.value,1);
  }
});
test('keyframes use times, segment curves, delay, repeats and alternate direction',async()=>{
  const clock=new Clock(),x=motionValue(0,clock),p=x.animateTo([0,10,20],{type:'keyframes',duration:1,delay:.1,ease:['linear','easeIn'],times:[0,.25,1],repeat:1,repeatType:'reverse'});
  clock.advance(50);assert.equal(x.value,0);clock.advance(300);close(x.value,10);clock.advance(1750);await p;close(x.value,0);
  for(const repeatType of ['loop','mirror']){
    const c=new Clock(),v=motionValue(0,c),done=v.animateTo([0,1],{duration:.1,repeat:1,repeatType,ease:[]});c.advance(200);await done;assert.equal(v.value,repeatType==='loop'?1:0);
  }
  const inf=x.animateTo(2,{duration:.1,repeat:Infinity});clock.advance(1000);x.stop();await inf;
  const flat=x.animateTo([2,2],{duration:.1,times:[0,1]});clock.advance(100);await flat;assert.equal(x.value,2);
  await x.animateTo([3]);assert.equal(x.value,3);await x.animateTo(4,{duration:0});assert.equal(x.value,4);
});
test('curves include standard names and custom bezier without endpoint drift',async()=>{
  for(const ease of ['linear','easeIn','easeOut','easeInOut','circIn','circOut','circInOut','backIn','backOut','backInOut','anticipate',[.2,.1,.8,.9]]){
    const c=new Clock(),x=motionValue(0,c),p=x.animateTo(1,{ease,duration:1});c.advance(250);assert.ok(Number.isFinite(x.value));c.advance(750);await p;assert.equal(x.value,1);
  }
});
test('decay computes target, clamps boundaries, and accepts inertia alias',async()=>{
  for(const type of ['decay','inertia']){
    const c=new Clock(),x=motionValue(1,c),p=x.animateTo(undefined,{type,velocity:20,timeConstant:100,min:0,max:2,restSpeed:.1});assert.equal(x.target(),2);c.finish();await p;assert.equal(x.value,2);
  }
  const c=new Clock(),x=motionValue(0,c),p=x.animateTo(undefined,{type:'decay',velocity:10});c.finish();await p;close(x.value,3.25);
});
test('invalid targets, repeat counts, spring parameters and keyframe times fail',()=>{
  const x=motionValue(0,new Clock());
  for(const fn of [()=>x.animateTo(NaN),()=>x.animateTo([]),()=>x.animateTo([0,Infinity]),()=>x.animateTo(1,{repeat:-1}),()=>x.animateTo(1,{repeat:.5}),()=>x.animateTo(1,{mass:0}),()=>x.animateTo(1,{stiffness:0}),()=>x.animateTo(1,{damping:-1}),()=>x.animateTo(1,{duration:Infinity}),()=>x.animateTo(1,{velocity:NaN})])assert.throws(fn);
  for(const times of [[],[1,1],[0,.5],[0,.8,.2,1],[0,NaN,1]])assert.throws(()=>x.animateTo([0,1,2],{times}),/times/);
});
test('attachments share the real renderer, bind dynamic targets, and retain ordinary handlers and attachments',async()=>{
  const target=signal(1),events=[];
  const props={get animate(){return {opacity:target.value};},initial:{opacity:0},transition:{duration:.1,ease:'linear'},onPointerDown:()=>events.push('down'),use:()=>events.push('attached')};
  const {host,app,node}=mount(()=>View({onPointerDown:props.onPointerDown,use:[props.use,animate(props)]}));assert.equal(node.styles.opacity,0);assert.deepEqual(events,['attached']);
  host.advance(50);close(node.styles.opacity,.5);host.advance(50);assert.equal(node.styles.opacity,1);
  target.value=.25;host.advance(100);assert.equal(node.styles.opacity,.25);host.pointer(node.id,'pointerdown',0,0);assert.deepEqual(events,['attached','down']);
  await app[Symbol.asyncDispose]();
});
test('hover/press priorities, cancel and pointer leave restore animate target',async()=>{
  const {host,app,node}=mount(()=>View({use:animate({animate:{scale:1,x:0},whileHover:{scale:1.1,x:2},whilePress:{scale:.9},transition:{type:false}})}));
  host.fire(node.id,'pointerenter');assert.equal(node.styles.scaleX,1.1);assert.equal(node.styles.translateX,2);
  host.pointer(node.id,'pointerdown',0,0);assert.equal(node.styles.scaleX,.9);
  host.pointer(node.id,'pointercancel',0,0);assert.equal(node.styles.scaleX,1.1);
  host.pointer(node.id,'pointerdown',0,0);host.pointer(node.id,'pointerup',0,0);assert.equal(node.styles.scaleX,1.1);
  host.fire(node.id,'pointerleave');assert.equal(node.styles.scaleX,1);assert.equal(node.styles.translateX,0);await app[Symbol.asyncDispose]();
});
test('Show waits for motion exit; final styles are applied before physical removal',async()=>{
  const visible=signal(true);
  const {host,app,node}=mount(()=>Show({get when(){return visible.value;},children:()=>View({use:animate({animate:{opacity:1},exit:{opacity:0},transition:{duration:.1,ease:'linear'}})})}));
  host.advance(100);visible.value=false;assert.equal(node.exiting,true);assert.notEqual(node.parent,null);
  host.advance(50);close(node.styles.opacity,.5);host.advance(50);await settle();assert.equal(node.styles.opacity,0);assert.equal(node.parent,null);app.dispose();
});
test('initial false and reduced motion jump transforms but preserve opacity interpolation',async()=>{
  const {host,app,node}=mount(()=>View({use:animate({initial:false,animate:{x:100,opacity:1},transition:{duration:.1}})}),{window:{reducedMotion:true}});
  assert.equal(node.styles.translateX,100);assert.equal(node.styles.opacity,1);host.advance(100);await app[Symbol.asyncDispose]();
  const b=mount(()=>View({use:animate({initial:{x:0,opacity:0},animate:{x:100,opacity:1},transition:{duration:.1}})}),{window:{reducedMotion:true}});
  assert.equal(b.node.styles.translateX,100);assert.equal(b.node.styles.opacity,0);b.host.advance(100);assert.equal(b.node.styles.opacity,1);await b.app[Symbol.asyncDispose]();
});
test('all element kinds mount and a direct motion attachment uses the same host',async()=>{
  const host=new TestingHost(),app=renderHost(()=>[View,Text,Image,Icon,Input,TextArea,Scroll,Path].map((component,i)=>component({name:'add',id:String(i),use:animate({animate:{opacity:1},transition:{type:false}})})),host,0);
  assert.deepEqual(host.nodes.slice(1).map(n=>n.kind),['view','text','image','icon','input','textarea','scroll','path']);await app[Symbol.asyncDispose]();
  assert.throws(()=>animate({})({}),/Element is not mounted/);
});
test('colors interpolate in OKLab, preserve alpha and share the native color parser',async()=>{
  const {host,app,node}=mount(()=>View({use:animate({initial:{backgroundColor:'#f00',borderColor:'rgba(0,0,0,0)'},animate:{backgroundColor:'#00f',borderColor:'white'},transition:{duration:1,ease:'linear'}})}));
  assert.equal(node.styles.backgroundColor,0xff0000ff);host.advance(500);
  // OKLab red/blue midpoint is purple with a nonzero green channel (not an sRGB average).
  const mid=node.styles.backgroundColor;assert.ok(((mid>>>16)&255)>50);assert.ok((node.styles.borderColor&255)>120);
  host.advance(500);assert.equal(node.styles.backgroundColor,0x0000ffff);assert.equal(node.styles.borderColor,0xffffffff);await app[Symbol.asyncDispose]();
  assert.throws(()=>mount(()=>View({use:animate({animate:{backgroundColor:'not-a-color'}})})),/Unsupported motion color/);
  for(const [source,value] of [['transparent',0],['black',255],['#AbC',0xaabbccff],['#abcd',0xaabbccdd],['#12345678',0x12345678],['rgb(100% 0% 0% / 50%)',0xff000080],['rgb(1, 2, 3)',0x010203ff]])assert.equal(parseColor(source),value);
  for(const source of ['#1','#ggg','red','rgb(1 2)','rgb(-1 2 3)','rgb(256 0 0)','rgba(0,0,0,2)','rgb(1x 2 3)','rgb(. 2 3)','rgb(1 2 3'])assert.equal(parseColor(source),-1);
});

test('gesture-only channels restore base styles and reactive transition changes are observed',async()=>{
  const transition=signal({type:false});
  const {host,app,node}=mount(()=>View({style:{scale:2,scaleX:3,backgroundColor:'#f00'},use:animate({style:{scale:2,scaleX:3,backgroundColor:'#f00'},whileHover:{scaleX:4,backgroundColor:'#00f'},get transition(){return transition.value;}})}));
  host.fire(node.id,'pointerenter');assert.equal(node.styles.scaleX,4);assert.equal(node.styles.backgroundColor,0x0000ffff);
  host.fire(node.id,'pointerleave');assert.equal(node.styles.scaleX,3);assert.equal(node.styles.backgroundColor,0xff0000ff);
  transition.value={duration:.1,ease:'linear'};host.fire(node.id,'pointerenter');host.advance(50);close(node.styles.scaleX,3.5);host.advance(50);assert.equal(node.styles.scaleX,4);
  await app[Symbol.asyncDispose]();
});

test('frame publication can retarget synchronously without completing the new track',async()=>{
  const clock=new Clock(),x=motionValue(0,clock);let next,finished=false;
  // Q5: MotionValue.value is no longer tracked; frame publications are observed with subscribe (same retargeting path).
  const e=x.subscribe(v=>{if(v===1)next=x.animateTo(2,{duration:.1,ease:'linear'}).then(()=>{finished=true;});});
  const first=x.animateTo(1,{duration:.1});clock.advance(100);await first;await settle();assert.equal(finished,false);
  clock.advance(100);await next;assert.equal(x.value,2);e.unsubscribe();
});
test('default frame clock works with browser rAF and the Node timer fallback',async()=>{
  const existing=globalThis.requestAnimationFrame;
  try {
    globalThis.requestAnimationFrame=callback=>{setTimeout(()=>callback(performance.now()),1);return 1;};
    const browser=motionValue(0);await browser.animateTo(1,{duration:.002});assert.equal(browser.value,1);
    delete globalThis.requestAnimationFrame;
    const node=motionValue(0);await node.animateTo(1,{duration:.002});assert.equal(node.value,1);
  } finally {if(existing===undefined)delete globalThis.requestAnimationFrame;else globalThis.requestAnimationFrame=existing;}
});
test('a queued host frame runs directly and channel-specific transitions override defaults',async()=>{
  class Frames extends TestingHost {requestFrame(fn){this.timer(()=>fn(this.now()),16);}}
  const host=new Frames(),app=renderHost(()=>View({use:animate({animate:{x:10,y:20,scale:2,rotate:30},transition:{default:{type:false},x:{duration:.1,ease:'linear'},scale:{type:false}}})}),host,0);
  const node=host.nodes[1];assert.equal(node.styles.translateY,20);assert.equal(node.styles.scaleY,2);assert.equal(node.styles.rotate,30);
  host.advance(50);close(node.styles.translateX,5);host.advance(50);assert.equal(node.styles.translateX,10);await app[Symbol.asyncDispose]();
});

test('web host receives the same animated styles and async-exit lifetime',async()=>{
  const document=new Document(),clock=new Clock(),visible=signal(true),root=document.createElement('main');document.body.insertBefore(root,null);
  document.defaultView.requestAnimationFrame=fn=>{clock.requestFrame(fn);return 1;};
  class WebFrames extends WebHost {now(){return 100000+clock.now();}}
  const host=new WebFrames(root),app=renderHost(()=>Show({get when(){return visible.value;},children:()=>View({use:animate({initial:{opacity:0},animate:{opacity:1,x:10},exit:{opacity:0},transition:{duration:.1,ease:'linear'}})})}),host,root);
  const element=root.childNodes.find(n=>n.tag==='div');assert.equal(element.style.opacity,'0');
  clock.advance(50);close(Number(element.style.opacity),.5);assert.match(element.style.transform,/translateX\(5px\)/);
  clock.advance(50);assert.equal(element.style.opacity,'1');assert.match(element.style.transform,/translateX\(10px\)/);
  visible.value=false;assert.equal(element.isConnected,true);clock.advance(100);await settle();assert.equal(element.isConnected,false);app.dispose();
});

test('disposing an application cancels pending exits before writing removed native-style nodes',async()=>{
  class StrictHost extends TestingHost {setStyleValue(node,key,value){assert.ok(this.nodes[node].parent!==null||this.nodes[node].exiting===false,'write after removal');super.setStyleValue(node,key,value);}}
  const host=new StrictHost(),app=renderHost(()=>View({use:animate({exit:{opacity:0}})}),host,0);app.dispose();host.advance(1000);await settle();
});
test('premultiplied OKLab fades keep visible hue and canonicalize transparent output',async()=>{
  const result=mount(()=>View({use:animate({initial:{backgroundColor:'#ff000000',borderColor:'#00000000'},animate:{backgroundColor:'#0000ffff',borderColor:'#ffffff00'},transition:{duration:1,ease:'linear'}})}));
  result.host.advance(500);assert.equal(result.node.styles.backgroundColor,0x0000ff80);assert.equal(result.node.styles.borderColor,0);
  await result.app[Symbol.asyncDispose]();
});

test('motion values created directly by an effect are cancelled on rerun without an enclosing Scope',async()=>{
  const clock=new Clock(),tick=signal(0),values=[];let done;
  const e=effect(()=>{tick.value;const value=motionValue(0,clock);values.push(value);done=value.animateTo(1);});
  const first=done;tick.value++;await first;clock.advance(100);assert.equal(values[0].value,0);assert.ok(values[1].value>0);e.dispose();await done;clock.finish();
});

test('native frame clock uses deterministic app time, including frames without callbacks',async t=>{
  const { loadNative } = await import('../host/load-native.mjs');
  const { disposeNativeSession } = await loadNative();
  t.after(disposeNativeSession);
  const {frameNow,setFrameTime,driveAnimationFrames,runAnimationFrames,requestAnimationFrame,cancelAnimationFrame}=await import('../../dist/host/window/raf.js');
  driveAnimationFrames(true);assert.equal(frameNow(),0);setFrameTime(100);assert.equal(frameNow(),100);
  let observed;requestAnimationFrame(time=>{observed=[time,frameNow()];});runAnimationFrames(200);assert.deepEqual(observed,[200,200]);
  runAnimationFrames(250);assert.equal(frameNow(),250);
  const cancelled=requestAnimationFrame(()=>assert.fail('cancelled'));cancelAnimationFrame(cancelled);runAnimationFrames(300);driveAnimationFrames(false);assert.ok(Number.isFinite(frameNow()));
});

test('a half-faded view reverses from its presented opacity without remounting',async()=>{
  const open=signal(true);let mounts=0;
  const {host,app,node}=mount(()=>Show({get when(){return open.value;},children:()=>{
    mounts++;return View({use:animate({animate:{opacity:1},exit:{opacity:0},transition:{duration:.1,ease:'linear'}})});
  }}));
  host.advance(100);open.value=false;host.advance(50);close(node.styles.opacity,.5);
  open.value=true;close(node.styles.opacity,.5);assert.equal(mounts,1);
  host.advance(50);close(node.styles.opacity,.75);host.advance(50);await settle();
  assert.equal(node.styles.opacity,1);assert.notEqual(node.parent,null);app.dispose();
});
test('replacing the binding during hover restores each handle to its own target',()=>{
  const a=motionValue(1),b=motionValue(.7),binding=signal(a);
  const style={get opacity(){return binding.value;}};
  const {host,app,node}=mount(()=>View({style,use:animate({style,whileHover:{opacity:.2},transition:{type:false}})}));
  host.fire(node.id,'pointerenter');
  assert.equal(a.peek(),.2);
  binding.value=b;
  assert.deepEqual([a.peek(),b.peek()],[1,.2]);
  host.fire(node.id,'pointerleave');
  assert.deepEqual([a.peek(),b.peek()],[1,.7]);
  app.dispose();
});
test('a view whose exit is taken back still follows its target and the pointer',()=>{
  const open=signal(true),to=signal(1);
  const {host,app,node}=mount(()=>Show({get when(){return open.value;},children:()=>
    View({use:animate({get animate(){return {opacity:to.value};},whileHover:{opacity:.2},exit:{opacity:0},transition:{duration:.1,ease:'linear'}})})}));
  host.advance(100);
  open.value=false;host.advance(50);to.value=.6;open.value=true;host.advance(100);close(node.styles.opacity,.6);
  to.value=.8;host.advance(100);close(node.styles.opacity,.8);
  host.fire(node.id,'pointerenter');host.advance(100);close(node.styles.opacity,.2);
  app.dispose();
});
test('a hover or press gives a value bound by the author back what it had',async()=>{
  const fade=motionValue(1),x=motionValue(5),end=motionValue(.5),still={type:false};
  const {host,app,node}=mount(()=>View({style:{opacity:fade,translateX:x},use:animate({style:{opacity:fade,translateX:x},strokeEnd:end,strokeStart:.1,
    animate:{x:5},whileHover:{opacity:.2,x:9,strokeEnd:.9,strokeStart:.4},whilePress:{opacity:.6},transition:still})}));
  const now=()=>[fade.peek(),x.peek(),end.peek(),node.attributes.get('strokeStart')];
  for(let i=0;i<2;i++){
    host.fire(node.id,'pointerenter');assert.deepEqual(now(),[.2,9,.9,'0.4']);
    host.pointer(node.id,'pointerdown',0,0);assert.equal(fade.peek(),.6);
    host.pointer(node.id,'pointercancel',0,0);assert.equal(fade.peek(),.2);
    host.fire(node.id,'pointerleave');assert.deepEqual(now(),[1,5,.5,'0.1']);
  }
  fade.set(.8);host.pointer(node.id,'pointerdown',0,0);host.pointer(node.id,'pointerup',0,0);assert.equal(fade.peek(),.8);
  await app[Symbol.asyncDispose]();
});

test('a replaced animate() attachment takes its pointer listeners along', () => {
  const which = signal(0);
  const { host, app } = mount(() => View({ get use() { which.value; return animate({ whilePress: { scale: .9 } }); } }));
  let live = 0; const { listen, unlisten } = host.events;
  host.events.listen = function (...args) { if (String(args[1]).startsWith('pointer')) live++; return listen.apply(this, args); };
  host.events.unlisten = function (...args) { if (String(args[1]).startsWith('pointer')) live--; return unlisten.apply(this, args); };
  which.value = 1; which.value = 2;
  assert.equal(live, 0);
  app.dispose();
});
