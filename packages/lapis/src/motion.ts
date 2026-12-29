import { effect, defer, Scope, signal, untracked } from './signals/index.js';
import { exit } from './runtime/attachments.js';
import type { Attachment } from './runtime/attachments.js';
import { getElementBinding, isElementMounted } from './runtime/runtime.js';
import type { Element } from './dom/dom-types.js';
import type { CSSProperties, StyleProperty } from './styling/style.js';
import { parseColor } from './styling/color.js';
import { attachmentValue, bindStyle, isMotionValue } from './motion/values.js';
import type { TransitionSpec, MotionClock, AnyMotionValue } from './motion/values.js';
export { keyframes } from '#keyframes';
export { exit } from './runtime/attachments.js';
export { drag, swipe, pinch } from './interaction/gestures.js';
export { MotionValue, MotionColor, motionValue, motionColor, derive, compositorFn, transform, springFollow, velocity, scrollRange, clamp, mix, interpolate, mixColor, registerFrameRequester, setScriptClock } from './motion/values.js';
export type { Easing, TransitionSpec, MotionClock, CompositorFn, AnyMotionValue } from './motion/values.js';
export type { DragConstraints } from './interaction/drag.js';
export interface Transition extends TransitionSpec {
  default?: TransitionSpec | undefined; x?: TransitionSpec | undefined; y?: TransitionSpec | undefined; scale?: TransitionSpec | undefined; scaleX?: TransitionSpec | undefined; scaleY?: TransitionSpec | undefined;
  rotate?: TransitionSpec | undefined; opacity?: TransitionSpec | undefined; backgroundColor?: TransitionSpec | undefined; borderColor?: TransitionSpec | undefined;
  /** <Path> trim and dash offset. */
  strokeStart?: TransitionSpec | undefined; strokeEnd?: TransitionSpec | undefined; strokeDashoffset?: TransitionSpec | undefined;
}
type NumericTarget = number | readonly number[];
export interface MotionTarget {
  x?: NumericTarget | undefined; y?: NumericTarget | undefined; scale?: NumericTarget | undefined; scaleX?: NumericTarget | undefined; scaleY?: NumericTarget | undefined;
  rotate?: NumericTarget | undefined; opacity?: NumericTarget | undefined; backgroundColor?: string | number | undefined; borderColor?: string | number | undefined; transition?: Transition | undefined;
  /** <Path> trim (0..1) and dash offset; on native a channel whose prop is a MotionValue animates on the compositor thread. */
  strokeStart?: NumericTarget | undefined; strokeEnd?: NumericTarget | undefined; strokeDashoffset?: NumericTarget | undefined;
}
export interface MotionProps {
  initial?: MotionTarget | false | undefined; animate?: MotionTarget | undefined; exit?: MotionTarget | undefined; transition?: Transition | undefined;
  whileHover?: MotionTarget | undefined; whilePress?: MotionTarget | undefined;
}
function color(value:string|number):number {const result=typeof value==='number'?value>>>0:parseColor(value);if(result<0)throw new TypeError('Unsupported motion color '+value);return result;}
const numericChannels=['x','y','scaleX','scaleY','rotate','opacity'] as const;
type NumericChannel=typeof numericChannels[number];
function numeric(target:MotionTarget,key:NumericChannel):NumericTarget|undefined {return key==='scaleX'?target.scaleX??target.scale:key==='scaleY'?target.scaleY??target.scale:target[key];}
function property(key:NumericChannel):StyleProperty{return key==='x'?'translateX':key==='y'?'translateY':key;}
function transitionFor(value:Transition|undefined,key:NumericChannel|'backgroundColor'|'borderColor'):TransitionSpec {
  const own=value?.[key]??((key==='scaleX'||key==='scaleY')?value?.scale:undefined)??value?.default??value;
  return own??(key==='opacity'||key==='backgroundColor'||key==='borderColor'?{}:{type:'spring',duration:.25,bounce:0});
}
/** <Path> attributes that motion animates (trim and dash offset); written with setAttribute, or driven through a bound MotionValue. */
const pathChannels=['strokeStart','strokeEnd','strokeDashoffset'] as const;
type PathChannel=typeof pathChannels[number];
export function animate(props:MotionProps & { style?: CSSProperties | undefined } & Partial<Record<PathChannel,unknown>>):Attachment<Element>{
  return element=>{
    const binding=getElementBinding(element);
    const {host,node}=binding;
    const clock:MotionClock={now:()=>host.now(),requestFrame:callback=>{
      // Reference hosts may deliver a frame inline. Keep a single queued turn.
      let synchronous=true;
      const deliver=():void=>{if(!isElementMounted(element)){stop();return;}callback(host.now());};
      host.requestFrame(()=>{if(synchronous)host.timer(deliver,16);else deliver();});
      synchronous=false;
    }};
    const owner=Scope.current()!;
    const channels=new Map<string,AnyMotionValue>();
    const channel=(key:string,seed:number,paint=false,path=false):AnyMotionValue=>{
      const existing=channels.get(key);
      if(existing)return existing;
      return owner.run(()=>{
        const value=attachmentValue(seed,paint,clock);
        defer(bindStyle(key,value,v=>{
          if(path){if(v!==undefined)host.setAttribute(node,key,String(v));}
          else host.setStyleValue(node,key as StyleProperty,v);
        },(prop,vid)=>host.bindValue(node,prop,vid)));
        channels.set(key,value);
        return value;
      });
    };
    const baseline:MotionTarget={x:0,y:0,scaleX:1,scaleY:1,rotate:0,opacity:1,backgroundColor:0,borderColor:0};
    if(typeof props.style?.scale==='number'){baseline.scaleX=props.style.scale;baseline.scaleY=props.style.scale;}
    for(const key of numericChannels){const value=props.style?.[property(key)];if(typeof value==='number')baseline[key]=value;}
    for(const key of ['backgroundColor','borderColor'] as const){const value=props.style?.[key];if(value!==undefined&&!isMotionValue(value))baseline[key]=value;}
    if(props.initial)for(const key of numericChannels){const value=numeric(props.initial,key);if(value!==undefined){const resolved=typeof value==='number'?value:value[value.length-1];if(resolved!==undefined)baseline[key]=resolved;}}
    // What a value bound by the author had before a hover or press took it over.
    const held=new Map<string,{value:AnyMotionValue;target:number}>();
    const pathSeed=(key:PathChannel):number=>{const own=props[key];return typeof own==='number'?own:key==='strokeEnd'?1:0;};
    const active=signal(true),hover=signal(false),press=signal(false);
    const stop=():void=>{for(const value of channels.values())value.stop();};
    // For a channel bound in style to a writable MotionValue, the targets of animate / initial / exit / whileHover drive that value (the animation runs on the compositor);
    // writing the channel again when it is bound to a derived (read-only) value is an error
    const boundTo=(key:NumericChannel|'backgroundColor'|'borderColor'):AnyMotionValue|undefined=>{
      const style=props.style;if(style===undefined)return undefined;
      const own=key==='x'?style.translateX:key==='y'?style.translateY:key==='scaleX'?style.scaleX:key==='scaleY'?style.scaleY:key==='rotate'?style.rotate:
        key==='opacity'?style.opacity:key==='backgroundColor'?style.backgroundColor:style.borderColor;
      const value=isMotionValue(own)?own:(key==='scaleX'||key==='scaleY')?style.scale:undefined;
      if(!isMotionValue(value))return undefined;
      if(value.readonly)throw new Error('motion: the '+key+' channel is bound to a derived (read-only) MotionValue; animate / initial / exit / whileHover cannot drive it');
      return value;
    };
    const go=(target:MotionTarget,instant=false):Promise<void>=>{
      const waits:Promise<unknown>[]=[],transition=target.transition??props.transition;
      for(const key of numericChannels){
        const value=numeric(target,key);if(value===undefined)continue;
        const bound=boundTo(key)??channel(property(key),baseline[key] as number);
        const reduced=host.context?.window.data.peek().reducedMotion&&key!=='opacity';
        waits.push(bound.animateTo(value,instant||reduced||host.motion==='instant'?{type:false}:transitionFor(transition,key)));
      }
      for(const key of ['backgroundColor','borderColor'] as const){
        const value=target[key];if(value===undefined)continue;
        const bound=boundTo(key)??channel(key,color(baseline[key]!),true);
        waits.push(bound.animateTo(color(value),instant||host.motion==='instant'?{type:false}:transitionFor(transition,key)));
      }
      for(const key of pathChannels){
        const value=target[key];if(value===undefined)continue;
        // A stroke drawing itself is movement: reduced motion skips it like the rest.
        const spec=instant||host.motion==='instant'||host.context?.window.data.peek().reducedMotion?{type:false as const}:(transition?.[key]??transition?.default??transition??{});
        const own=props[key];
        if(isMotionValue(own)){if(own.readonly)throw new Error('motion: '+key+' is bound to a derived (read-only) MotionValue');waits.push(own.animateTo(value,spec));continue;}
        waits.push(channel(key,pathSeed(key),false,true).animateTo(value,spec));
      }
      return Promise.all(waits).then(()=>{});
    };
    const update=():void=>{
      if(!active.value)return;
      const passing:MotionTarget={...(hover.value?props.whileHover:undefined),...(press.value?props.whilePress:undefined)};
      const target:MotionTarget={...props.animate,...passing};
      const restore=(key:string,covered:boolean,bound:()=>AnyMotionValue|undefined):number|undefined=>{
        const previous=held.get(key);
        if(!covered&&!previous)return undefined;
        const value=bound();
        if(previous&&previous.value!==value){
          held.delete(key);
          previous.value.jump(previous.target);
        }
        if(covered){
          if(value&&previous?.value!==value)held.set(key,{value,target:value.target()});
          return undefined;
        }
        held.delete(key);
        return previous?.value===value?previous?.target:undefined;
      };
      const resolvedTransition=target.transition??props.transition;
      if(resolvedTransition!==undefined)target.transition=resolvedTransition;
      for(const key of numericChannels){
        const before=restore(key,numeric(passing,key)!==undefined,()=>boundTo(key)),base=channels.has(property(key))&&!boundTo(key)?baseline[key]:before;
        if(numeric(target,key)===undefined&&base!==undefined)target[key]=base;
      }
      for(const key of ['backgroundColor','borderColor'] as const){
        const before=restore(key,passing[key]!==undefined,()=>boundTo(key)),base=channels.has(key)&&!boundTo(key)?baseline[key]:before;
        if(target[key]===undefined&&base!==undefined)target[key]=base;
      }
      for(const key of pathChannels){
        const own=props[key],before=restore(key,passing[key]!==undefined,()=>isMotionValue(own)?own:undefined),base=channels.has(key)&&!isMotionValue(own)?pathSeed(key):before;
        if(target[key]===undefined&&base!==undefined)target[key]=base;
      }
      untracked(()=>{void go(target);});
    };
    if(props.initial!==undefined&&props.initial!==false)void go(props.initial,true);
    if(props.initial===false&&props.animate)void go(props.animate,true);
    effect(update);
    for(const [kind,handler] of [
      ['pointerenter',()=>{hover.value=true;}],['pointerleave',()=>{hover.value=false;press.value=false;}],
      ['pointerdown',()=>{press.value=true;}],['pointerup',()=>{press.value=false;}],['pointercancel',()=>{press.value=false;}],
    ] as const){element.addEventListener(kind,handler);defer(()=>element.removeEventListener(kind,handler));}
    defer(()=>{active.value=false;stop();});
    exit<Element>(()=>{
      const target=props.exit;if(!target)return;
      active.value=false;
      // Instant hosts (tests) jump to the exit target: the exit finishes synchronously.
      if(host.motion==='instant'){void go(target,true);stop();return;}
      return go(target);
    }, { onCancel: () => { active.value=true; } })(element);
  };
}
