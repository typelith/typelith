// Value API of MotionValue.
// The script backend (Web / test / explicit clock) runs directly; the native backend (compositor value table) is checked with a fake lith:native:lapis backend against the TS side of the protocol:
// delivery only when subscribed, coalesced per frame, animateTo finished by ValueEnd (FIFO), .value reads the presented table, derived values are read-only, binding goes through bindValue.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as wire from '../../../../tools/lapis/ui-wire.mjs';
import {registerHooks} from 'node:module';
import {WindowMotionRegistry} from '../../dist/host/resources/motion-state.js';
import {
  motionValue, motionColor, MotionValue, MotionColor, derive, compositorFn, transform, springFollow, velocity,
  interpolate, mixColor, clamp, mix, VM, setScriptClock,
} from '../../dist/motion/values.js';
import {effect, scope} from '../../dist/signals/index.js';

class Clock {
  time=0; frames=[];
  now(){return this.time;}
  requestFrame(fn){this.frames.push(fn);}
  advance(ms){this.time+=ms;const frames=this.frames;this.frames=[];for(const fn of frames)fn(this.time);}
  finish(){for(let i=0;i<2000&&this.frames.length;i++)this.advance(16);}
}
const settle=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};

/** A fake compositor value table: records commands; the test plays the compositor (frame / events). */
class FakeBackend {
  motion = new WindowMotionRegistry();
  next=1; log=[]; rows=new Map(); subscribed=new Set();
  create(value,flags){const vid=this.next++|1<<24;this.rows.set(vid,{value,velocity:0,flags:1});this.log.push(['create',vid,value,flags]);return vid;}
  set(vid,value,keep){this.log.push(['set',vid,value,keep]);}
  animate(vid,kind,duration,p0,p1,p2,p3,flags,from,target,velocity,delay){this.log.push(['animate',vid,kind,duration,p0,p1,p2,p3,flags,from,target,velocity,delay]);}
  keyframes(vid,period,iterations,direction,delay,keys){this.log.push(['keyframes',vid,period,iterations,direction,delay,keys]);}
  stop(vid){this.log.push(['stop',vid]);}
  release(vid){this.log.push(['release',vid]);this.rows.delete(vid);}
  subscribe(vid,on){this.log.push(['subscribe',vid,on]);if(on)this.subscribed.add(vid);else this.subscribed.delete(vid);}
  derive(ir,inputs){const out=[];for(let k=0;k<ir[2];k++){const vid=this.next++|1<<24;this.rows.set(vid,{value:NaN,velocity:0,flags:9});out.push(vid);}this.log.push(['derive',[...ir],inputs,out]);return out;}
  builtin(op,source,p0,p1,p2){const vid=this.next++|1<<24;this.log.push(['builtin',vid,op,source,p0,p1,p2]);return vid;}
  read(vid,field){const r=this.rows.get(vid);if(!r||r.value!==r.value)return NaN;return field===0?r.value:field===1?r.velocity:r.flags;}
  /** One compositor frame: presented rows, then ValueChange only for subscribed values whose value changed. */
  frame(values){for(const [vid,value] of values){const r=this.rows.get(vid);const changed=r.value!==value;r.value=value;if(changed&&this.subscribed.has(vid))native.dispatchValueEvent(6,vid,value,0);}}
  ops(kind){return this.log.filter(e=>e[0]===kind);}
}
const fakeBackendUrl = 'data:text/javascript,export let backend; export function motionState() { return backend.motion; } export function set(value) { backend = value; }';
const fakeBackend = await import(fakeBackendUrl);
const nativeValuesUrl = new URL('../../dist/motion/values.js?native-test', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '#values-backend' && context.parentURL === nativeValuesUrl) {
      return { url: fakeBackendUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const native = await import(nativeValuesUrl);
hooks.deregister();

async function withBackend(fn) {
  const backend = new FakeBackend();
  fakeBackend.set(backend);
  try { await fn(backend); }
  finally { fakeBackend.set(undefined); }
}

test('opcodes used by transform match crates/lapis/src/wire.rs',()=>{
  const ops=wire.members('VmOp');
  const magic=wire.VM_MAGIC;
  assert.equal(VM.magic,magic);
  for(const [ts,rust] of [['sub','Sub'],['mul','Mul'],['ge','Ge'],['select','Select'],['clamp','Clamp'],['interp','Interp'],['mixColor','MixColor'],['out','Out']])assert.equal(VM[ts],ops[rust],ts);
});

test('mixColor is the line-by-line port of color.rs (same vectors as crates/lapis/src/vm_tests.rs)',()=>{
  for(const [a,b,t,want] of [[0xff0000ff,0x0000ffff,.5,0x8c53a2ff],[0xff0000ff,0x0000ffff,.25,0xc6496dff],[0x3b82f6ff,0xef444480,.7,0xae739ea6],
    [0x00000000,0xffffffff,.5,0xffffff80],[0x10203040,0xf0e0d0c0,.333,0x8e8d8c6b],[0x22c55eff,0x22c55eff,.9,0x22c55eff]])assert.equal(mixColor(a,b,t),want);
  assert.ok(Number.isNaN(mixColor(0,0,NaN)));
  assert.equal(interpolate(50,[0,100,200],[1,.5,0]),.75);
  assert.equal(interpolate(-5,[0,100],[0,1]),0);
  assert.equal(interpolate(200,[0,100],[0,1],{clamp:false}),2);
  assert.equal(clamp(5,0,1),1);assert.equal(mix(10,20,.25),12.5);
});

test('script values: set / jump / velocity / animateTo resolves true or false, subscribe delivers now and per change',async()=>{
  const clock=new Clock(),x=motionValue(0,clock),seen=[];
  assert.ok(x instanceof MotionValue);
  const sub=x.subscribe(v=>seen.push(v));
  assert.deepEqual(seen,[0]);
  const done=x.animateTo(10,{duration:.1,ease:'linear'});
  clock.advance(50);assert.ok(Math.abs(x.get()-5)<1e-9);assert.ok(x.velocity>0);
  const interrupted=x.animateTo(20,{duration:.1});
  assert.equal(await done,false);
  clock.finish();assert.equal(await interrupted,true);assert.equal(x.value,20);
  x.set(3);x.jump(4);assert.equal(x.velocity,0);
  sub.unsubscribe();x.set(5);
  assert.equal(seen.at(-1),4);
  x.dispose();
});

test('.value is untracked; reading it in a reactive scope warns once',()=>{
  const warnings=[];const warn=console.error;console.error=m=>warnings.push(String(m));
  try{
    const clock=new Clock(),x=motionValue(1,clock);let runs=0;
    const e=effect(()=>{runs++;x.value;});
    x.set(2);x.set(3);
    assert.equal(runs,1,'the effect does not rerun');
    assert.equal(warnings.filter(w=>w.includes('not tracked')).length,1);
    const f=effect(()=>{x.value;});f.dispose();
    assert.equal(warnings.filter(w=>w.includes('not tracked')).length,1,'warned once');
    // get() / peek() never warn
    const g=effect(()=>{x.get();x.peek();});g.dispose();e.dispose();
  }finally{console.error=warn;}
});

test('motionColor animates in OKLab and derive / compositorFn accept script functions',async()=>{
  const clock=new Clock(),c=motionColor('#ff0000',clock);
  assert.ok(c instanceof MotionColor);assert.equal(c.get(),0xff0000ff);
  const done=c.animateTo('#0000ff',{duration:.1,ease:'linear'});clock.advance(50);
  assert.equal(c.get(),mixColor(0xff0000ff,0x0000ffff,.5));
  clock.finish();assert.equal(await done,true);assert.equal(c.get(),0x0000ffff);
  const y=motionValue(0,clock);
  assert.equal(derive([y],v=>v*2).peek(),y.peek()*2);
  assert.equal(compositorFn(v=>v)(4),4);
});

test('script derive / transform / springFollow / velocity follow their inputs',async()=>{
  const clock=new Clock(),y=motionValue(0,clock);
  const halfIr=[VM.magic,1,1,2,1,2,.5,VM.mul+1*256+0*65536+128*16777216,0,VM.out+1*65536,0];
  const half=derive([y],compositorFn({ir:halfIr,fn:v=>v*.5,src:'t.tsx:1:1'}));
  assert.ok(half instanceof MotionValue);assert.equal(half.readonly,true);
  const scale=transform(y,[0,400],[1,.5]);
  const tint=transform(y,[0,100,200],['#ff0000','#00ff00','#0000ff']);
  assert.ok(tint instanceof MotionColor);
  y.set(100);
  assert.equal(half.get(),50);assert.equal(scale.get(),.875);assert.equal(tint.get(),0x00ff00ff);
  y.set(150);assert.equal(tint.get(),mixColor(0x00ff00ff,0x0000ffff,.5));
  y.set(1000);assert.equal(scale.get(),.5);
  assert.throws(()=>half.set(1),/read-only/);
  assert.throws(()=>transform(y,[0,0],[1,2]),/increase/);
  assert.throws(()=>transform(y,[0],[1]),/same length/);
  const pair=derive([y],{ir:[VM.magic,1,2,1,0,2,VM.out,0,VM.out+256,0],fn:v=>[v,v]});
  assert.ok(Array.isArray(pair)&&pair.length===2);
  // springFollow / velocity on the script clock
  const target=motionValue(0,clock);
  const follow=springFollow(target,{stiffness:300,damping:30});
  const speed=velocity(follow);
  target.set(100);clock.advance(16);clock.advance(16);
  assert.ok(follow.get()>0&&follow.get()<100);assert.ok(speed.get()>0);
  clock.finish();assert.ok(Math.abs(follow.get()-100)<.01);
});

test('a derived value that is disposed ends what feeds it, and its clock',()=>{
  const clock=new Clock(),x=motionValue(0,clock),one=transform(x,[0,1],[0,10]);
  const pair=derive([x],{ir:[VM.magic,1,2,1,0,2,VM.out,0,VM.out+256,0],fn:v=>[v,v]});
  const listening=()=>x.core.listeners.size;
  assert.equal(listening(),2);one.dispose();one.dispose();x.set(1);assert.equal(one.peek(),0);assert.equal(listening(),1);
  pair[0].dispose();x.set(2);assert.deepEqual(pair.map(v=>v.peek()),[1,2]);pair[1].dispose();assert.equal(listening(),0);
  const owner=scope();owner.run(()=>{springFollow(x,{stiffness:100,damping:0});velocity(x);});
  x.set(50);clock.advance(16);clock.advance(16);assert.equal(clock.frames.length,1);
  owner.dispose();clock.advance(16);assert.equal(clock.frames.length,0);assert.equal(listening(),0);assert.equal(x.core.rested.size,0);
});

test('velocity(value) goes to zero when the value stops, however it stops, and not between two targets',()=>{
  const clock=new Clock(),x=motionValue(0,clock),speed=velocity(x),seen=[],linear={duration:.1,ease:'linear'};
  const run=()=>{x.set(0);void x.animateTo(10,linear);clock.advance(50);assert.equal(speed.peek(),100);};
  run();clock.advance(50);assert.deepEqual([x.velocity,speed.peek()],[0,0]);
  x.set(0);void x.animateTo([0,10,10],linear);clock.advance(50);assert.equal(speed.peek(),200);
  clock.advance(50);assert.equal(speed.peek(),0);
  run();x.stop();assert.equal(speed.peek(),0);
  run();x.set(5);assert.equal(speed.peek(),0);
  run();void x.animateTo(5,{type:false});assert.equal(speed.peek(),0);
  run();const sub=speed.subscribe(v=>seen.push(v));void x.animateTo(20,linear);clock.advance(50);assert.ok(!seen.includes(0));sub.unsubscribe();
});

test('a velocity observer can start the next animation at rest or during a delay',async()=>{
  for(const delayed of [false,true]){
    const clock=new Clock(),x=motionValue(0,clock),speed=velocity(x),linear={duration:.1,ease:'linear'};
    const first=x.animateTo(10,linear);clock.advance(50);
    let next;
    speed.subscribe(v=>{if(v===0)next=x.animateTo(20,linear);});
    const waiting=delayed?x.animateTo(15,{delay:.1}):undefined;
    if(!delayed)clock.advance(50);
    assert.ok(next);x.stop();
    assert.deepEqual(await Promise.all([first,waiting,next]),[!delayed,delayed?false:undefined,false]);
  }
});

test('dev mode: derive also runs ir in the TS reference interpreter and warns once when it disagrees with fn',async()=>{
  const {evalIr}=await import('../../dist/motion/vm.js');
  const {checkCompositorFns}=await import('../../dist/motion/values.js');
  const clock=new Clock(),y=motionValue(2,clock);
  const twiceIr=[VM.magic,1,1,2,1,2,2,VM.mul+1*256+0*65536+128*16777216,0,VM.out+1*65536,0];
  const warnings=[];const warn=console.error;console.error=m=>warnings.push(String(m));
  try{
    checkCompositorFns(evalIr);
    const good=derive([y],{ir:twiceIr,fn:v=>v*2,src:'good.tsx:1:1'});
    const bad=derive([y],{ir:twiceIr,fn:v=>v*3,src:'bad.tsx:4:20'});
    // booleans, also inside tuples, compare as 0 / 1
    const flags=derive([y],{ir:[VM.magic,1,2,2,1,3,1,VM.ge+1*256+0*65536+128*16777216,0,VM.out+1*65536,0,VM.out+256+65536,0],fn:v=>[v>=1,v>=1]});
    y.set(5);y.set(-1);
    assert.equal(good.get(),-2);assert.equal(bad.get(),-3,'production behaviour: the value is what fn computes');
    assert.deepEqual(flags.map(v=>v.get()),[0,0]);
    // invalid program (rejected natively by the Rust loader): dev mode warns once and does not throw
    derive([y],{ir:[VM.magic,1,1,1,0,1,VM.out+1*65536+5*16777216,0],fn:v=>v,src:'broken.tsx:2:2'});
    assert.equal(warnings.length,2,warnings.join('\n'));
    assert.match(warnings[1],/broken\.tsx:2:2.*invalid expression-engine program/);
    assert.match(warnings[0],/compositor function and its expression-engine program disagree \(bad\.tsx:4:20\): fn\(2\) = \[6\], ir = \[4\]/);
    // production mode (null) calls only fn
    checkCompositorFns(null);warnings.length=0;
    const quiet=derive([y],{ir:twiceIr,fn:v=>v*4});y.set(1);
    assert.equal(quiet.get(),4);assert.equal(warnings.length,0);
  }finally{console.error=warn;checkCompositorFns(null);}
});

test('renderTest clock: setScriptClock drives values without an explicit clock',async()=>{
  const clock=new Clock();setScriptClock(clock);
  try{
    const x=motionValue(0);const done=x.animateTo(1,{duration:.1});clock.finish();assert.equal(await done,true);assert.equal(x.value,1);
  }finally{setScriptClock(null);}
});

test('compositor values: create / set / animateTo map to commands; ValueEnd resolves in order',async()=>withBackend(async b=>{
  const { motionValue, dispatchValueEvent } = native;
  const x=motionValue(5);
  assert.equal(x.vid,b.ops('create')[0][1]);assert.deepEqual(b.ops('create')[0].slice(2),[5,0]);
  assert.equal(x.value,5,'reads the presented table');
  x.set(7);assert.deepEqual(b.ops('set')[0].slice(2),[7,true]);
  x.jump(8);assert.deepEqual(b.ops('set')[1].slice(2),[8,false]);
  b.frame([[x.vid,8]]);
  // spring / tween / decay / instant / keyframes
  const p1=x.animateTo(100,{type:'spring',stiffness:300,damping:20});
  const p2=x.animateTo(50,{duration:.2,ease:'linear'});
  const p3=x.animateTo(undefined,{type:'decay',velocity:400,min:0,max:200});
  const p4=x.animateTo(9,{type:false});
  const p5=x.animateTo([0,10,0],{duration:.4,repeat:1,repeatType:'reverse',times:[0,.5,1]});
  const [spring,tween,decay,instant]=b.ops('animate');
  assert.deepEqual(spring.slice(2,8),[2,0,300,20,1,0]);
  assert.deepEqual(tween.slice(2,8),[1,200,0,0,1,1]);
  assert.equal(decay[2],3);assert.ok(Math.abs(decay[4]-Math.exp(-1/.325))<1e-12);assert.deepEqual([decay[5],decay[6],decay[8],decay[11]],[0,200,2,400]);
  assert.equal(instant[2],0);assert.equal(instant[10],9);
  const keys=b.ops('keyframes')[0];
  assert.deepEqual(keys.slice(2,6),[400,2,2,0]);
  assert.deepEqual(keys[6].filter((_,i)=>i%6<2),[0,0,.5,10,1,0]);
  // the compositor ends them in order: interrupted ×4, then done
  for(const reason of [1,1,1,1,0])dispatchValueEvent(7,x.vid,0,reason);
  assert.deepEqual(await Promise.all([p1,p2,p3,p4,p5]),[false,false,false,false,true]);
  x.dispose();
  assert.deepEqual(b.ops('release')[0],['release',x.vid]);
}));

test('compositor values: subscribe sends only while subscribed and coalesces per frame',async()=>withBackend(async b=>{
  const { motionValue, dispatchValueEvent } = native;
  const x=motionValue(0),seen=[];
  assert.equal(b.ops('subscribe').length,0,'nothing is sent back without subscribers');
  const s1=x.subscribe(v=>seen.push(['a',v])),s2=x.subscribe(v=>seen.push(['b',v]));
  assert.deepEqual(b.ops('subscribe').map(e=>e[2]),[true],'one subscription command for two subscribers');
  assert.deepEqual(seen,[['a',0],['b',0]]);
  b.frame([[x.vid,1]]);b.frame([[x.vid,1]]);b.frame([[x.vid,2]]);
  assert.deepEqual(seen.slice(2),[['a',1],['b',1],['a',2],['b',2]],'one delivery per frame, none when unchanged');
  // a TS write notifies at once; the compositor's echo of the same value is not delivered again
  x.set(5);dispatchValueEvent(6,x.vid,5,0);
  assert.deepEqual(seen.slice(6),[['a',5],['b',5]]);
  s1.unsubscribe();s2.unsubscribe();
  assert.deepEqual(b.ops('subscribe').map(e=>e[2]),[true,false]);
  b.frame([[x.vid,9]]);assert.equal(seen.length,8);
  assert.throws(()=>x.subscribe(()=>{throw Error('initial');}),/initial/);
  assert.equal(b.subscribed.has(x.vid),false);
  x.set(10);
  x.dispose();
}));

test('compositor derived values, transform programs and builtins',async()=>withBackend(async b=>{
  const { motionValue, transform, MotionColor, springFollow, velocity, derive, dispatchValueEvent } = native;
  const y=motionValue(0);
  const scale=transform(y,[0,400],[1,.5]);
  const [, ir, inputs, outs]=b.ops('derive')[0];
  assert.deepEqual(inputs,[y.vid]);assert.equal(scale.vid,outs[0]);
  assert.deepEqual(ir.slice(0,6),[VM.magic,1,1,2,6,2],'header: 1 in, 1 out, 2 regs, the table, 2 instructions');
  assert.deepEqual(ir.slice(6,12),[2,3,0,400,1,.5],'Interp table [n, flags = clamp both ends, xs, ys]');
  assert.equal(ir[12],VM.interp+1*256+0*65536+128*16777216);
  assert.equal(scale.value,1,'before the first frame the derived value is computed locally');
  assert.throws(()=>scale.set(2),/read-only/);
  const tint=transform(y,[0,100],['#000000','#ffffff']);
  assert.ok(tint instanceof MotionColor);
  const tintIr=b.ops('derive')[1][1];
  assert.ok(tintIr.includes(0x000000ff)&&tintIr.includes(0xffffffff));
  const s=springFollow(y);const v=velocity(s);
  assert.deepEqual(b.ops('builtin').map(e=>[e[2],e[3]]),[[1,y.vid],[2,s.vid]]);
  // ValueFault warns once with the source position
  const warnings=[];const warn=console.error;console.error=m=>warnings.push(String(m));
  try{const h=derive([y],{ir:[VM.magic,1,1,1,0,1,VM.out,0],fn:a=>a,src:'app.tsx:3:9'});dispatchValueEvent(10,h.vid,2,0);dispatchValueEvent(10,h.vid,2,0);
    assert.equal(warnings.length,1);assert.match(warnings[0],/NaN.*app\.tsx:3:9/);
    // A value the compositor has no place for is another matter than a NaN
    const r=derive([y],{ir:[VM.magic,1,1,1,0,1,VM.out,0],fn:a=>a,src:'app.tsx:4:9'});dispatchValueEvent(10,r.vid,-1,2);
    assert.match(warnings[1],/refused.*app\.tsx:4:9/);assert.doesNotMatch(warnings[1],/NaN/);}finally{console.error=warn;}
  for(const value of [y,scale,tint,s,v])value.dispose();
}));

test('bindStyle: compositor values bind channels; other hosts follow with setStyleValue; layout properties are rejected',async()=>withBackend(async b=>{
  const { motionValue, motionColor, bindStyle, bindCodes } = native;
  const calls=[];
  const set=v=>calls.push(['style',v]),bind=(p,vid)=>{calls.push(['bind',p,vid]);return true;};
  const x=motionValue(3),c=motionColor(0xff0000ff);
  const unbind=bindStyle('scale',x,set,bind);
  assert.deepEqual(calls,[['bind',2,x.vid],['bind',3,x.vid],['style',undefined]]);
  unbind();assert.deepEqual(calls.slice(3),[['bind',2,0],['bind',3,0]]);
  bindStyle('backgroundColor',c,set,bind);assert.deepEqual(calls.at(-2),['bind',64,c.vid]);
  assert.throws(()=>bindStyle('width',x,set,bind),/cannot be bound/);
  assert.throws(()=>bindStyle('backgroundColor',x,set,bind),/needs a color/);
  assert.throws(()=>bindStyle('opacity',c,set,bind),/needs a number/);
  assert.deepEqual(['translateX','translateY','rotate','opacity','borderColor','height'].map(bindCodes),[[0],[1],[9],[4],[65],[]]);
  assert.throws(()=>bindStyle('opacity',x,set,()=>false),/requires a compositor/);
  assert.throws(()=>native.bindScroll(0,x,{bind:()=>false},false),/requires a compositor/);
  assert.throws(()=>native.derive([x],v=>2*v),/not expanded/);
  assert.throws(()=>native.compositorFn(v=>v),/not expanded/);
  assert.throws(()=>bindStyle('opacity',motionValue(1,new Clock()),set,bind),/requires a compositor/);
  const script=await import('../../dist/motion/values.js');
  const webX=script.motionValue(3);
  const web=[];
  const off1=script.bindStyle('opacity',webX,v=>web.push(['x',v]),()=>false);
  const clock=new Clock(),s=script.motionValue(1,clock);
  const off2=script.bindStyle('opacity',s,v=>web.push(['s',v]),bind);
  webX.set(.5);s.set(.5);off1();off2();s.set(.25);webX.set(.25);
  assert.deepEqual(web,[['x',3],['s',1],['x',.5],['s',.5]]);
}));

test('owner disposal releases compositor values and resolves pending animations false',async()=>withBackend(async b=>{
  const { motionValue } = native;
  const owner=scope();let x;
  owner.run(()=>{x=motionValue(1);});
  const p=x.animateTo(4,{duration:1});
  owner.dispose();
  assert.equal(await p,false);
  assert.deepEqual(b.ops('release').map(e=>e[1]),[x.vid]);
}));

test('renderTest({ motion: "clock" }): style={{ x: v }} follows the value on the virtual clock without re-rendering',async()=>{
  const {renderTest}=await import('../../dist/testing.js');
  const {View}=await import('../../dist/dom/elements.js');
  let x,renders=0;
  const t=renderTest(()=>{renders++;x=motionValue(0);return View({style:{translateX:x,width:10}});},{motion:'clock'});
  const view=t.find(View).element;
  const node=t.host.nodes.find(n=>n.kind==='view');
  assert.equal(node.styles.translateX,0);
  const done=x.animateTo(100,{duration:.1,ease:'linear'});
  t.advance(48);
  assert.ok(node.styles.translateX>0&&node.styles.translateX<100,String(node.styles.translateX));
  t.advance(100);
  assert.equal(await done,true);
  assert.equal(node.styles.translateX,100);
  assert.equal(renders,1,'the binding writes the style, the component does not render again');
  assert.ok(view);
  t.dispose();
});

test('duration and bounce drive the same oscillator on the script clock and compositor', async () => {
  for (const bounce of [-1, 0, .5, 1]) {
    const spec = {type:'spring',duration:.5,bounce,mass:2};
    const w = 4*Math.PI;
    await withBackend(async b => {
      const x = native.motionValue(0);
      void x.animateTo(1,spec);
      assert.deepEqual(b.ops('animate')[0].slice(2,8),[2,0,2*w*w,4*w*(1-bounce),2,0]);
    });
    const clock = new Clock(), x = motionValue(0,clock);
    void x.animateTo(1,spec);
    let peak = 0;
    for (let i=0;i<100;i++) {
      clock.advance(10);
      peak = Math.max(peak,x.value);
    }
    assert.equal(peak>1,bounce>0);
  }
  const clock = new Clock(), x = motionValue(0,clock);
  void x.animateTo(1,{type:'spring'});
  clock.advance(125);
  assert.ok(Math.abs(x.value-(1-(1+Math.PI)*Math.exp(-Math.PI)))<1e-8);
});
