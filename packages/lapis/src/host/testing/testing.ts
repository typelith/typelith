import { holding } from '../../runtime/callbacks.js';
import { activates } from '../../a11y/roles.js';
import { ResizeHub } from '../../runtime/resize.js';
import { ImageQueue } from '../resources/image-queue.js';
import type { ImageSource } from '../../graphics/assets.js';
import { findRoot, WindowState } from '../../window/window.js';
import { mountedHosts, type Renderer } from '../../runtime/runtime.js';
import { ScriptCore, setTestMotion, type CompositorCore, type TestMotion, type Track } from '../../motion/values.js';
import type { RenderRoot, RenderOptions } from '../../window/window.js';
import type { DOMRect, Element, InputElement, Event, PointerEvent, PointerType, KeyboardEvent, InputEvent, FocusEvent, WheelEvent, WheelPhase, StaticRange, ClipboardEvent } from '../../dom/dom-types.js';
import { Dispatcher, bubbles, cancelable } from '../../dom/events.js';
import type { EventControl } from '../../dom/events.js';
import { MountHost } from '../protocol/contract.js';
import { assertWebClasses, hasWebClasses } from '../web/web-classes.js';
import type { AnchorPlacement, Box, ElementKind, UiEventName } from '../protocol/contract.js';
import { maxLength as maxLengthFilter, singleLine } from '../../text-input/filters.js';
import type { InputFilter } from '../../text-input/filters.js';
import { applyFilters } from '../../text-input/filter-engine.js';
import { ensureWindowRegistered } from '../../window/window-class.js';

/** Grapheme boundaries of s (0 and length included); code points when Intl.Segmenter is missing. */
export function graphemeBoundaries(s:string):number[] {
  const out=[0];
  // F6: name the standard API directly; retain the Web code-point fallback.
  const seg=typeof Intl==='undefined'?undefined:Intl?.Segmenter;
  if(seg!==undefined){for(const part of new seg(undefined,{granularity:'grapheme'}).segment(s))out.push(part.index+part.segment.length);return out;}
  for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c>=0xd800&&c<=0xdbff&&i+1<s.length)i++;out.push(i+1);}
  return out;
}
function prevGrapheme(s:string,at:number):number {let best=0;for(const b of graphemeBoundaries(s))if(b<at)best=b;return best;}
function nextGrapheme(s:string,at:number):number {for(const b of graphemeBoundaries(s))if(b>at)return b;return s.length;}
import type { Semantics } from '../../a11y/tree.js';
import type { TestingSemanticsSource } from './testing-a11y.js';
export class Rect implements DOMRect {
  constructor(readonly width=0, readonly height=0, readonly x=0, readonly y=0) {}
  get top():number{return this.y;} get left():number{return this.x;}
  get right():number{return this.x+this.width;} get bottom():number{return this.y+this.height;}
  toJSON():unknown { return {x:this.x,y:this.y,width:this.width,height:this.height,top:this.top,left:this.left,right:this.right,bottom:this.bottom}; }
}
// The host's own event objects are dispatched before currentTarget is set and cleared after (DX: Event<Element | null>).
export class TestEvent implements PointerEvent<Element | null>,KeyboardEvent<Element | null>,InputEvent<Element | null>,ClipboardEvent<Element | null>,FocusEvent<Element | null>,WheelEvent<Element | null>,EventControl {
  readonly timeStamp=0; readonly detail=0;
  currentTarget:Element|null=null; readonly bubbles:boolean; cancelable:boolean; defaultPrevented=false;
  private propagationStopped=false;
  private immediate=false;
  clientX=0; clientY=0; button=0; buttons:number;
  /** A GestureEvent's cumulative scale and clockwise rotation (degrees); `canceled` on an OS-cancelled gestureend. */
  scale=1; rotation=0; canceled=false;
  altKey=false; ctrlKey=false; metaKey=false; shiftKey=false;
  pointerId=1; pointerType:PointerType='mouse'; isPrimary=true; pressure=0; width=1; height=1;
  readonly code:string; readonly repeat=false; inputType='insertText'; isComposing=false;
  /** beforeinput's target range (offsets in the value before the edit); input events report none. */
  ranges:readonly StaticRange[]=[];
  readonly clipboardData=null;
  getTargetRanges():readonly StaticRange[] { return this.ranges; }
  deltaX=0; readonly deltaZ=0; deltaMode=0; precise=false; phase:WheelPhase='none';
  get offsetX():number {
    const box = (this.currentTarget ?? this.target)?.getBoundingClientRect();
    return box ? this.clientX - box.left : this.clientX;
  }
  get offsetY():number {
    const box = (this.currentTarget ?? this.target)?.getBoundingClientRect();
    return box ? this.clientY - box.top : this.clientY;
  }
  constructor(readonly type:string,readonly target:Element,readonly key='',readonly data:string|null=null,readonly deltaY=0,readonly relatedTarget:Element|null=null) {
    this.bubbles=bubbles(type);
    this.cancelable=cancelable(type);
    this.buttons=type==='pointerdown'?1:0;
    this.code=key.length===1&&key.toLowerCase()!==key.toUpperCase()?'Key'+key.toUpperCase():key.length===1&&key>='0'&&key<='9'?'Digit'+key:key;
  }
  get event():Event { return this; }
  preventDefault():void { if(this.cancelable)this.defaultPrevented=true; }
  stopPropagation():void { this.propagationStopped=true; }
  stopImmediatePropagation():void { this.immediate=this.propagationStopped=true; }
  immediateStopped():boolean { return this.immediate; }
  setCurrent(element:Element|null):void { this.currentTarget=element; }
  stopped():boolean { return this.propagationStopped; }
  finish():void {}
}
export class MemoryNode implements InputElement {
  rules: readonly InputFilter[] = [];
  parent:number|null=null; readonly children:number[]=[]; readonly attributes=new Map<string,string>();
  readonly styles: Partial<Record<import('../../styling/style.js').StyleProperty,import('../../styling/style.js').StyleValue>> = {};
  exiting=false; hitThrough=false; inert=false;
  value=''; selectionStart:number|null=0; selectionEnd:number|null=0;
  /** Written `value` attribute (controlled) / user edits so far (uncontrolled keeps the edited value). */
  controlled=false; dirty=false; private initial='';
  direction:'forward'|'backward'|'none'='none';
  /** The composition range while composing (marked text), and what it replaced (restored on cancel). */
  composition:{start:number;end:number;original:string;anchor:number;focus:number}|null=null;
  get defaultValue():string {return this.initial;}
  set defaultValue(value:string) {this.initial=value;if(!this.controlled&&!this.dirty)this.value=value;}
  get selectionDirection():'forward'|'backward'|'none'|null {return this.kind==='input'||this.kind==='textarea'?this.direction:null;}
  setSelectionRange(start:number,end:number,direction:'forward'|'backward'|'none'='none'):void {
    const len=this.value.length,s=Math.max(0,Math.min(len,start)),e=Math.max(s,Math.min(len,end));
    const changed=s!==this.selectionStart||e!==this.selectionEnd;
    this.selectionStart=s;this.selectionEnd=e;this.direction=direction;
    if(changed)this.host.fire(this.id,'selectionchange');
  }
  select():void {this.setSelectionRange(0,this.value.length);}
  /** DOM setRangeText (no input events, like the browser). */
  setRangeText(text:string,start?:number,end?:number,mode:'select'|'start'|'end'|'preserve'='preserve'):void {
    const len=this.value.length,s=Math.max(0,Math.min(len,start??this.selectionStart??0)),e=Math.max(s,Math.min(len,end??this.selectionEnd??s));
    const oldStart=this.selectionStart??0,oldEnd=this.selectionEnd??0,delta=text.length-(e-s),newEnd=s+text.length;
    this.value=this.value.substring(0,s)+text+this.value.substring(e);
    this.host.valueChanged(this.id);
    let a:number,b:number;
    if(mode==='select'){a=s;b=newEnd;}
    else if(mode==='start'){a=b=s;}
    else if(mode==='end'){a=b=newEnd;}
    else {
      const map=(p:number):number=>p>e?p+delta:p>s?s:p;
      a=map(oldStart);b=map(oldEnd);
      if(oldStart===oldEnd&&oldStart>s&&oldStart<=e){a=b=newEnd;}
    }
    this.setSelectionRange(a,b);
  }
  readonly captures=new Set<number>(); scrollTop=0; scrollLeft=0;
  constructor(readonly host:TestingHost,readonly id:number,readonly kind:string,public content='') {}
  addEventListener(type:string,listener:(event:Event)=>void):void {this.host.events.listen(this.id,type as UiEventName,listener);}
  removeEventListener(type:string,listener:(event:Event)=>void):void {this.host.events.unlisten(this.id,type as UiEventName,listener);}
  contains(other:Element|null):boolean {if(!(other instanceof MemoryNode)||other.host!==this.host)return false;for(let n:number|null=other.id;n!==null;n=this.host.nodes[n]!.parent)if(n===this.id)return true;return false;}
  focus(options?:{preventScroll?:boolean;focusVisible?:boolean}):void {
    if(this.exiting||this.host.blocked(this.id)||!this.host.connected(this.id)||this.host.active===this.id)return;
    const previous=this.host.active;
    this.host.active=this.id;
    this.host.visibleFocus=options?.focusVisible!==false;
    if(previous!==null){this.host.fire(previous,'blur','',null,0,this);this.host.fire(previous,'focusout','',null,0,this);}
    this.host.fire(this.id,'focus','',null,0,previous===null?null:this.host.element(previous));
    this.host.fire(this.id,'focusin','',null,0,previous===null?null:this.host.element(previous));
    this.host.notifyFocus();
  }
  blur():void { if(this.host.active===this.id) {this.host.active=null;this.host.fire(this.id,'blur');this.host.fire(this.id,'focusout');this.host.notifyFocus();} }
  getBoundingClientRect():DOMRect { return this.host.measure(this.id); }
  scrollTo(options?:{left?:number;top?:number;behavior?:'auto'|'instant'|'smooth'}):void;
  scrollTo(x:number,y:number):void;
  scrollTo(x?:number|{left?:number;top?:number;behavior?:'auto'|'instant'|'smooth'},y?:number):void {
    if(typeof x==='number') {this.scrollLeft=x;this.scrollTop=y!;}
    else {this.scrollLeft=x?.left??this.scrollLeft;this.scrollTop=x?.top??this.scrollTop;}
    this.host.fire(this.id,'scroll');
  }
  scrollIntoView(_arg?:boolean|{behavior?:'auto'|'instant'|'smooth';block?:'start'|'center'|'end'|'nearest';inline?:'start'|'center'|'end'|'nearest'}):void { this.host.record('scrollIntoView '+this.id); }
  setPointerCapture(id:number):void {this.captures.add(id);}
  releasePointerCapture(id:number):void {this.captures.delete(id);}
  hasPointerCapture(id:number):boolean {return this.captures.has(id);}
}
export interface TestBox { width:number; height:number; x?:number; y?:number }
/** A scoped value clock. Outside a render or event, use the most recently mounted test. */
class TestClock implements TestMotion {
  private readonly borrowed = new Map<CompositorCore, ScriptCore>();
  private readonly tracks = new Set<Track>();
  constructor(readonly host: TestingHost) {}
  get current(): TestClock | undefined {
    const root = findRoot();
    if (!root) return this;
    const host = (root.renderer as Renderer<unknown>).host;
    return host instanceof TestingHost ? host.valueClock : undefined;
  }
  now(): number { return this.host.now(); }
  requestFrame(fn: (time:number) => void): void { this.host.timer(() => fn(this.now()), 16); }
  begin(track: Track): TestClock | null {
    if (this.host.motion === 'instant') return null;
    this.tracks.add(track);
    return this;
  }
  // Module values predate renderTest. Keep their listeners and last write, but never wait for ValueEnd.
  resolve(value: CompositorCore): ScriptCore {
    let core = this.borrowed.get(value);
    if (!core) {
      core = new ScriptCore(value.get(), this, value.readonly, value.color, value.listeners);
      this.borrowed.set(value, core);
    }
    return core;
  }
  dispose(): void {
    let previous: TestClock | undefined;
    for (const host of mountedHosts()) if (host instanceof TestingHost && host !== this.host && host.valueClock) previous = host.valueClock;
    setTestMotion(previous);
    for (const track of this.tracks) track.stop();
    this.tracks.clear();
    for (const [value, core] of this.borrowed) {
      core.dispose();
      if (!value.readonly) value.restore(core.get());
    }
    this.borrowed.clear();
  }
}
export class TestingHost extends MountHost<number> {
  valueClock: TestClock | undefined;
  startMotion(): void { this.valueClock = new TestClock(this); setTestMotion(this.valueClock); }
  readonly haptics: import('../native/native-menu.js').HapticKind[] = [];
  override get supportsHaptic(): boolean { return true; }
  override haptic(kind: import('../native/native-menu.js').HapticKind): void { this.haptics.push(kind); }
  consumePointer(id: number): void { this.events.dismissed.swallow(id); }
  readonly resize = new ResizeHub();
  private readonly measured = new Map<number, TestBox>();
  /** Nodes with a loader source. `cancel` drops the request and lets settle() go on. */
  private readonly images = new Map<number, { readonly key: string; cancel: () => void }>();
  private imageQueue: ImageQueue<string> | undefined;
  private readonly blobNames = new WeakMap<Blob, string>();
  private blobCount = 0;
  readonly nodes:MemoryNode[]=[];
  private readonly held=new Set<number>();
  private readonly calls:string[]=[];
  readonly events:Dispatcher<number>;
  active:number|null=null;
  /** Accessibility semantics, once a semantic query activated them; every tree change below reports to them. */
  semantics:Semantics|undefined; semanticsSource:TestingSemanticsSource|undefined;
  /** Semantic hints (VirtualList rows' aria-posinset / aria-setsize): read by the semantics only, never attributes. */
  readonly hints=new Map<number,Map<string,string>>();
  // F6: override the optional host hook explicitly.
  override setSemanticHint(node:number,name:string,value:string|null):void{let map=this.hints.get(node);if(value===null)map?.delete(name);else{if(map===undefined)this.hints.set(node,map=new Map<string,string>());map.set(name,value);}this.semantics?.subtreeChanged(node);}
  /** A text entry's value changed outside setAttribute (typing). */
  valueChanged(node:number):void{this.semantics?.attributeChanged(node,'value');}
  private clock=0; private timerId=0; private timers:{id:number;at:number;fn:()=>void}[]=[];
  private readonly focusWatchers = new Set<() => void>();
  watchFocus(callback: () => void): () => void { this.focusWatchers.add(callback); return () => { this.focusWatchers.delete(callback); }; }
  protected override cancelComposition():void { if(this.active!==null)this.cancel(this.active); }
  notifyFocus(): void {
    this.back.composition(this.active!==null && this.nodes[this.active]!.composition!==null);
    this.back.refresh();
    for (const callback of this.focusWatchers) callback();
  }
  hasFocus(node: number): boolean {
    for (let current = this.active; current !== null; current = this.nodes[current]!.parent) if (current === node) return true;
    return false;
  }
  detach(node: number): void {
    if (this.active !== null && this.element(node).contains(this.element(this.active))) this.element(this.active).blur();
    this.semantics?.removing(node);
    this.unlink(node);
  }
  private unlink(node: number): number | null {
    const record = this.nodes[node]!, parent = record.parent;
    if (parent !== null) {
      const siblings = this.nodes[parent]!.children;
      siblings.splice(siblings.indexOf(node), 1);
      record.parent = null;
    }
    return parent;
  }
  now():number{return this.clock;}
  timer(fn:()=>void,ms:number):number{const id=++this.timerId;this.timers.push({id,at:this.clock+ms,fn});return id;}
  /** Virtual time of the earliest pending timer. */
  nextTimer():number|undefined{let next:number|undefined;for(const t of this.timers)if(next===undefined||t.at<next)next=t.at;return next;}
  cancelTimer(id:number):void{this.timers=this.timers.filter(t=>t.id!==id);}
  advance(ms:number):void{this.semantics?.flush();this.clock+=ms;const due=this.timers.filter(t=>t.at<=this.clock);this.timers=this.timers.filter(t=>t.at>this.clock);holding(()=>{for(const t of due)if(this.context)this.context.event(t.fn);else t.fn();});this.semantics?.flush();}
  private layerRoots:{root:number;hierarchy:number;top:number}|undefined;
  // F6: these members implement the MountHost contract.
  override createWindow(options:RenderOptions):WindowState {
    ensureWindowRegistered();
    return new WindowState(options,()=>this.element(0),()=>this.element(this.layers().top));
  }
  constructor(readonly sizes: Readonly<Record<string, TestBox>> = {}, override readonly motion: 'instant'|'clock' = 'clock', readonly strictClasses = false) {
    super();
    if (strictClasses && !hasWebClasses()) assertWebClasses('');
    this.nodes.push(new MemoryNode(this,0,'root'));
    this.events=new Dispatcher(node=>this.nodes[node]!.parent,node=>this.element(node),()=>this.context?.owner?.disposed===true);
  }
  /** The operation log behind TestApp.log(); renderTest({log:false}) turns it off (benchmarks: no harness allocation per operation). */
  logging=true;
  record(call:string):void { if(this.logging)this.calls.push(call); }
  log():string[] { return this.calls.slice(); }
  createElement(kind:ElementKind):number {
    const id=this.nodes.length; this.nodes.push(new MemoryNode(this,id,kind));
    this.resize.register(this.element(id), () => this.connected(id) && !this.nodes[id]!.exiting, () => this.measure(id));
    this.record('createElement '+id+' '+kind);return id;
  }
  createText(text:string):number {
    const id=this.nodes.length;this.nodes.push(new MemoryNode(this,id,'#text',text));
    this.record('createText '+id+' '+JSON.stringify(text));return id;
  }
  children(node:number):number[] { return this.nodes[node]!.children.slice(); }
  next(node:number):number|null {
    const parent=this.nodes[node]!.parent;
    if(parent===null)return null;
    const siblings=this.nodes[parent]!.children;
    return siblings[siblings.indexOf(node)+1]??null;
  }
  insert(parent:number,child:number,before:number|null):void {
    // App content appended to the window root stays below the layer roots.
    if(before===null&&parent===0&&this.layerRoots&&child!==this.layerRoots.hierarchy&&child!==this.layerRoots.top)before=this.layerRoots.hierarchy;
    if (before === child) return;
    const children = this.nodes[parent]!.children;
    if (before !== null && !children.includes(before)) throw new Error('Invalid insertion anchor');
    const previous = this.unlink(child);
    children.splice(before === null ? children.length : children.indexOf(before), 0, child);
    this.nodes[child]!.parent = parent;
    this.record('insert '+parent+' '+child+' '+(before===null?'null':String(before)));
    this.semantics?.inserted(parent,child,previous);
  }
  override cancelExit(node:number):void {this.nodes[node]!.exiting=false;this.semantics?.subtreeChanged(node);}
  startExit(node:number,mode:'sync'|'wait'|'popLayout'):void {
    if (this.active !== null && this.element(node).contains(this.element(this.active))) this.element(this.active).blur();
    this.semantics?.exiting(node);const record=this.nodes[node]!;record.exiting=true;record.captures.clear();if(this.active===node)this.active=null;this.record('exit-start '+node+' '+mode);this.semantics?.subtreeChanged(node);}
  private releaseImage(node: number): void {
    this.images.get(node)?.cancel();
    this.images.delete(node);
  }
  /** Loaders are queued as on the other hosts, but nothing is decoded: a loaded picture is only a name. */
  override imageSource(node: number, src: ImageSource | undefined): void {
    if (src === undefined || typeof src === 'string') {
      this.releaseImage(node);
      return this.setAttribute(node, 'src', src ?? null);
    }
    if (src instanceof Blob) {
      this.releaseImage(node);
      const name = this.blobNames.get(src) ?? 'blob:lapis/' + (++this.blobCount);
      this.blobNames.set(src, name);
      return this.setAttribute(node, 'src', name);
    }
    const queue = this.imageQueue ?? (this.imageQueue = new ImageQueue<string>(async () => '', () => {},
      tick => { if (this.motion === 'instant') queueMicrotask(tick); else this.timer(tick, 16); }));
    const key = src.key, previous = this.images.get(node);
    if (previous?.key === key) { queue.touch(key); return; }
    previous?.cancel(); // The shown src stays until the new one is ready.
    // settle() waits until `settled` is called: the load ended, or nobody wants it any more.
    const settled = (this.context!.renderer as Renderer<number>).track(new Promise<void>(() => {}));
    const image = { key, cancel: settled };
    this.images.set(node, image);
    const show = (): void => this.setAttribute(node, 'src', 'blob:lapis/load/' + key);
    const loaded = (): void => { try { this.fire(node, 'load'); } finally { settled(); } };
    if (queue.touch(key) !== undefined) {
      // A cache hit is inside the src binding, maybe before onLoad is bound: the event comes later.
      show();
      queueMicrotask(() => { if (this.images.get(node) === image) loaded(); });
      return;
    }
    const stop = queue.request(src, value => {
      if (value !== undefined) { show(); loaded(); return; }
      this.images.delete(node);
      this.setAttribute(node, 'src', null);
      try { this.fire(node, 'error'); } finally { settled(); }
    });
    image.cancel = () => { stop(); settled(); };
  }
  remove(node:number):void {
    this.releaseImage(node);
    this.detach(node);
    this.events.remove(node);
    this.record('remove '+node);
  }
  setStyleValue(node:number,property:import('../../styling/style.js').StyleProperty,value:import('../../styling/style.js').StyleValue):void {this.nodes[node]!.styles[property]=value;this.record('setStyleValue '+node+' '+property+' '+JSON.stringify(value??null));if(property==='display')this.semantics?.subtreeChanged(node);}
  setText(node:number,text:string):void {this.nodes[node]!.content=text;this.record('setText '+node+' '+JSON.stringify(text));this.semantics?.textChanged(node);}
  setHitThrough(node:number,through:boolean):void {this.nodes[node]!.hitThrough=through;this.record('setHitThrough '+node+' '+through);}
  setAttribute(node:number,name:string,value:string|null):void {
    const record=this.nodes[node]!;
    if(name==='class'&&value!==null&&this.strictClasses)assertWebClasses(value);
    if(value===null)record.attributes.delete(name);else record.attributes.set(name,value);
    if(name==='value'){record.value=value??'';record.controlled=value!==null;}
    if(name==='defaultValue')record.defaultValue=value??'';
    this.record('setAttribute '+node+' '+name+' '+JSON.stringify(value));
    this.semantics?.attributeChanged(node,name);
  }
  listen(node:number,event:UiEventName,handler:(e:Event)=>void):void {this.events.listen(node,event,handler);this.record('listen '+node+' '+event);}
  connected(node:number):boolean {
    let current:number|null=node;
    while(current!==null) {if(current===0)return true;current=this.nodes[current]!.parent;}
    return false;
  }
  private box(node:number):TestBox|undefined {
    const record=this.nodes[node]!;
    return this.measured.get(node)??this.sizes[record.attributes.get('id')??'']??this.sizes[record.kind];
  }
  measure(node:number):DOMRect {
    if(!this.connected(node))throw new Error('Cannot measure an unmounted element');
    this.record('measure '+node);const size=this.box(node);return new Rect(size?.width,size?.height,size?.x,size?.y);
  }
  requestFrame(callback:(time:number)=>void):void {this.record('requestFrame');callback(0);}
  element(node:number):MemoryNode {return this.nodes[node]!;}
  target(element:Element):number {
    if(!(element instanceof MemoryNode)||element.host!==this)throw new Error('Portal target belongs to another host');
    return element.id;
  }
  layers():{root:number;hierarchy:number;top:number} {
    if(!this.layerRoots) {const hierarchy=this.createLayer(),top=this.createLayer();this.insert(0,hierarchy,null);this.insert(0,top,null);this.layerRoots={root:0,hierarchy,top};}
    return this.layerRoots;
  }
  hasLayers():boolean {return this.layerRoots!==undefined;}
  createLayer():number {
    const node=this.createElement('view');
    this.setStyleValue(node,'position','absolute');for(const side of ['top','right','bottom','left'] as const)this.setStyleValue(node,side,0);
    this.setHitThrough(node,true);return node;
  }
  override setLanguage(tag:string):void {this.record('language '+tag);}
  override setColorScheme(setting:'light'|'dark'|'system',resolved:'light'|'dark'):void {this.record('colorScheme '+setting+' '+resolved);}
  setInert(node:number,inert:boolean):void {this.nodes[node]!.inert=inert;if(inert&&this.active!==null&&this.blocked(this.active))this.element(this.active).blur();this.record('setInert '+node+' '+inert);this.semantics?.subtreeChanged(node);}
  private contentInert=false;
  setContentInert(inert:boolean):void {
    this.contentInert=inert;this.record('setContentInert '+inert);
    if(this.active!==null&&this.blocked(this.active))this.element(this.active).blur();
    for(const id of this.nodes[0]!.children)this.semantics?.subtreeChanged(id);
  }
  /** A modal layer or its page blocks this very node (and so its subtree). */
  isInert(id:number):boolean {const n=this.nodes[id]!;return n.inert||this.contentInert&&n.parent===0&&id!==this.layerRoots?.hierarchy&&id!==this.layerRoots?.top;}
  override afterLayout(fn: () => void): void { fn(); }
  override draft(node: number, editor: InputElement): string {
    const c = this.nodes[node]!.composition;
    return c ? editor.value.slice(0, c.start) + c.original + editor.value.slice(c.end) : editor.value;
  }
  focused():number|null {return this.active;}
  /** Tab order as on the native host: positive tabIndex first (ascending, ties in tree order),
   *  then 0 in tree order; disabled, negative and blocked nodes are skipped; aria-disabled stays. */
  visibleFocus=false;
  focusShown():boolean {return this.visibleFocus;}
  tabOrder(node:number):number[] {
    const out:{id:number;tab:number}[]=[];
    const visit=(id:number):void=>{
      const n=this.nodes[id]!;
      if(this.blocked(id))return;
      // the native rule (host/input/input.ts tabIndexOf): fields, links and the activation roles are Tab stops without a tabIndex
      const attr=n.attributes.get('tabIndex'),tab=attr===undefined?(n.kind==='input'||n.kind==='textarea'||n.kind==='link'||activates(n.attributes.get('role')??'')?0:-1):Number(attr);
      if(!n.attributes.has('disabled')&&tab>=0)out.push({id,tab});
      for(const child of n.children)visit(child);
    };
    if(this.connected(node))visit(node);
    return [...out.filter(e=>e.tab>0).sort((a,b)=>a.tab-b.tab),...out.filter(e=>e.tab===0)].map(e=>e.id);
  }
  /** aria-disabled="true" on the node or an ancestor: clicks do not activate it. */
  ariaDisabled(node:number):boolean {for(let n:number|null=node;n!==null;n=this.nodes[n]!.parent)if(this.nodes[n]!.attributes.get('aria-disabled')==='true')return true;return false;}
  /** Anchored nodes: node → [target, placement]; the testing host only records them. */
  readonly anchors=new Map<number,{target:number|null;placement:AnchorPlacement;rect?:()=>Box}>();
  /** Arrow nodes → the anchored node they are on. */
  readonly arrows=new Map<number,number>();
  private readonly sides=new Map<number,(side:AnchorPlacement['side'])=>void>();
  /** Nothing is placed here: a test says that the anchored `node` is now on `side`. */
  placeOn(node:number,side:AnchorPlacement['side']):void {this.sides.get(node)?.(side);}
  anchor(node:number,target:number|null,placement:AnchorPlacement,onSide:(side:AnchorPlacement['side'])=>void,rect?:()=>Box):()=>void {
    this.anchors.set(node,rect===undefined?{target,placement}:{target,placement,rect});this.setStyleValue(node,'position','absolute');
    let current=placement.side;
    this.sides.set(node,side=>{if(side!==current){current=side;onSide(side);}});
    this.record('anchor '+node+' '+(target??'window')+' '+placement.side+'-'+placement.align+' '+placement.offset+' '+placement.padding+(placement.flip?' flip':'')+(placement.shift?' shift':'')+(placement.fit?' fit':'')+(rect===undefined?'':' rect'));
    return ()=>{if(this.anchors.get(node)?.target===target){this.anchors.delete(node);this.sides.delete(node);this.record('anchor '+node+' none');}};
  }
  anchorArrow(node:number,overlay:number):()=>void {
    this.arrows.set(node,overlay);this.setStyleValue(node,'position','absolute');
    return ()=>{this.arrows.delete(node);};
  }
  private dispatch(node:number,kind:UiEventName,event:TestEvent):void {
    // A picture ends its loading behind a modal layer too: that is no input.
    if(this.context?.owner?.disposed || kind!=='load'&&kind!=='error'&&this.blocked(node))return;
    if(this.context)this.context.event(() => this.events.dispatch(node,kind,event));
    else this.events.dispatch(node,kind,event);
  }
  /** Inside an inert (modal-blocked) or exiting subtree. */
  blocked(node:number):boolean {for(let n:number|null=node;n!==null;n=this.nodes[n]!.parent)if(this.isInert(n)||this.nodes[n]!.exiting)return true;return false;}
  setSize(node:number,width:number,height:number):void {
    this.measured.set(node,{...this.box(node),width,height});this.resize.flush();
  }
  dispose():void {
    for (const node of [...this.images.keys()]) this.releaseImage(node);
    this.imageQueue?.dispose();
    this.valueClock?.dispose();this.valueClock=undefined;
    this.semantics?.dispose();this.semantics=undefined;this.resize.dispose();if(this.layerRoots) {this.remove(this.layerRoots.hierarchy);this.remove(this.layerRoots.top);this.layerRoots=undefined;}
  }
  text(node:number):string {const n=this.nodes[node]!;return n.content+n.children.map(child=>this.text(child)).join('');}
  pointer(node:number,kind:UiEventName,x:number,y:number,id=1,type:PointerType='mouse',options?:{button?:number;pressure?:number;width?:number;height?:number;isPrimary?:boolean;ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean;altKey?:boolean}):void{
    const captured=this.nodes.find(n=>n.captures.has(id));if(captured)node=captured.id;
    const event=new TestEvent(kind,this.element(node));event.clientX=x;event.clientY=y;event.pointerId=id;event.pointerType=type;
    if(kind==='pointerdown')this.held.add(id);else if(kind==='pointerup'||kind==='pointercancel')this.held.delete(id);else if(kind==='pointermove'&&this.held.has(id))event.buttons=1;
    if(options){
      if(options.button!==undefined)event.button=options.button;
      if(options.pressure!==undefined)event.pressure=options.pressure;
      if(options.width!==undefined)event.width=options.width;
      if(options.height!==undefined)event.height=options.height;
      if(options.isPrimary!==undefined)event.isPrimary=options.isPrimary;
      if(options.ctrlKey!==undefined)event.ctrlKey=options.ctrlKey;
      if(options.metaKey!==undefined)event.metaKey=options.metaKey;
      if(options.shiftKey!==undefined)event.shiftKey=options.shiftKey;
      if(options.altKey!==undefined)event.altKey=options.altKey;
    }
    holding(()=>this.dispatch(node,kind,event));
  }
  wheel(node:number,deltaX:number,deltaY:number,options?:{clientX?:number;clientY?:number;ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean;altKey?:boolean;precise?:boolean;phase?:WheelPhase;deltaMode?:number}):TestEvent{
    const event=new TestEvent('wheel',this.element(node),'',null,deltaY);
    event.deltaX=deltaX;event.button=-1;
    if(options){
      if(options.clientX!==undefined)event.clientX=options.clientX;
      if(options.clientY!==undefined)event.clientY=options.clientY;
      if(options.ctrlKey!==undefined)event.ctrlKey=options.ctrlKey;
      if(options.metaKey!==undefined)event.metaKey=options.metaKey;
      if(options.shiftKey!==undefined)event.shiftKey=options.shiftKey;
      if(options.altKey!==undefined)event.altKey=options.altKey;
      if(options.precise!==undefined)event.precise=options.precise;
      if(options.phase!==undefined)event.phase=options.phase;
      if(options.deltaMode!==undefined)event.deltaMode=options.deltaMode;
    }
    this.record('dispatch '+node+' wheel');
    holding(()=>this.dispatch(node,'wheel',event));
    this.semantics?.flush();
    return event;
  }
  /** Text editing events: beforeinput carries the target range. IME updates are notifications of a committed edit. */
  fireEdit(node:number,kind:UiEventName,data:string|null,inputType:string,isComposing:boolean,start=0,end=0):TestEvent {
    if(kind==='input')this.valueChanged(node);
    const event=new TestEvent(kind,this.element(node),'',data);event.inputType=inputType;event.isComposing=isComposing;
    if(isComposing)event.cancelable=false;
    if(kind==='beforeinput')event.ranges=[{startOffset:start,endOffset:end,collapsed:start===end}];
    this.record('dispatch '+node+' '+kind);this.dispatch(node,kind,event);return event;
  }
  /** The field's synchronous filters: the `filter` attribute, `maxLength`, and single line for <Input>. */
  override setFilters(node: number, rules: readonly InputFilter[]): void { this.nodes[node]!.rules = rules; }
  filters(node:number):InputFilter[] {
    const n=this.nodes[node]!,list=[...n.rules];
    const max=Number(n.attributes.get('maxLength')??NaN);
    if(Number.isInteger(max)&&max>=0)list.push(maxLengthFilter(max));
    if(n.kind==='input')list.unshift(singleLine());
    return list;
  }
  editable(node:number):boolean {
    const n=this.nodes[node]!;
    return (n.kind==='input'||n.kind==='textarea')&&!n.attributes.has('readOnly')&&!n.attributes.has('disabled')&&!this.blocked(node);
  }
  private select(n:MemoryNode,anchor:number,focus:number):void {n.selectionStart=Math.min(anchor,focus);n.selectionEnd=Math.max(anchor,focus);n.direction=anchor<focus?'forward':anchor>focus?'backward':'none';}
  private selectionChanged(n:MemoryNode,start:number|null,end:number|null):void {if(n.selectionStart!==start||n.selectionEnd!==end)this.fire(n.id,'selectionchange');}
  /** A user edit: filters, then beforeinput → value → input → selectionchange. Returns whether the value changed. */
  userEdit(node:number,start:number,end:number,text:string,inputType:string,backward=false):boolean {
    const n=this.nodes[node]!;if(!this.editable(node))return false;
    const edit=applyFilters(this.filters(node),n.value,start,end,text,0,backward);
    if(edit===null)return false;
    const data=inputType.startsWith('delete')?null:edit.text,s0=n.selectionStart,e0=n.selectionEnd;
    if(this.fireEdit(node,'beforeinput',data,inputType,false,edit.start,edit.end).defaultPrevented)return false;
    n.value=n.value.substring(0,edit.start)+edit.text+n.value.substring(edit.end);n.dirty=true;this.select(n,edit.caret,edit.caret);
    this.fireEdit(node,'input',data,inputType,false);
    this.selectionChanged(n,s0,e0);
    return true;
  }
  /** IME marked text (set_marked): not filtered; compositionstart on the first update. */
  compose(node:number,text:string,select?:readonly [number,number]):void {
    const n=this.nodes[node]!;if(!this.editable(node))return;
    const s0=n.selectionStart,e0=n.selectionEnd;
    if(n.composition===null){
      const a=Math.min(s0??0,n.value.length),b=Math.max(a,Math.min(e0??a,n.value.length));
      n.composition={start:a,end:b,original:n.value.substring(a,b),anchor:n.direction==='backward'?b:a,focus:n.direction==='backward'?a:b};
      if (node===this.active) this.back.composition(true);
      this.fireEdit(node,'compositionstart','','',true);
    }
    const c=n.composition;
    this.fireEdit(node,'beforeinput',text,'insertCompositionText',true,c.start,c.end);
    n.value=n.value.substring(0,c.start)+text+n.value.substring(c.end);n.dirty=true;c.end=c.start+text.length;
    const sel=select??[text.length,text.length];
    this.select(n,c.start+Math.max(0,Math.min(text.length,sel[0])),c.start+Math.max(0,Math.min(text.length,sel[1])));
    this.fireEdit(node,'compositionupdate',text,'',true);
    this.fireEdit(node,'input',text,'insertCompositionText',true);
    this.selectionChanged(n,s0,e0);
  }
  /** Commit (insertText replacing the whole composition): the filters see it as an insertion into the text before the composition; when
   *  they take none of it, the composition is cancelled. */
  commit(node:number,text:string):void {
    const n=this.nodes[node]!;if(!this.editable(node))return;
    if(n.composition===null)this.compose(node,'');
    const c=n.composition!,s0=n.selectionStart,e0=n.selectionEnd,to=c.start+c.original.length;
    const before=n.value.substring(0,c.start)+c.original+n.value.substring(c.end),r=applyFilters(this.filters(node),before,c.start,to,text,0,false);
    if(r===null){this.cancel(node);return;}
    // a mask can change the text around: one edit that also covers the composition
    const start=Math.min(r.start,c.start),end=Math.max(r.end,to),shift=c.end-to;
    const edit={start,end:end+shift,text:before.substring(start,r.start)+r.text+before.substring(r.end,end),caret:r.caret};
    this.fireEdit(node,'beforeinput',edit.text,'insertCompositionText',true,edit.start,edit.end);
    n.value=n.value.substring(0,edit.start)+edit.text+n.value.substring(edit.end);n.composition=null;this.select(n,edit.caret,edit.caret);
    this.fireEdit(node,'compositionupdate',edit.text,'',true);
    this.fireEdit(node,'input',edit.text,'insertCompositionText',true);
    if(node===this.active)this.back.composition(false);
    this.fireEdit(node,'compositionend',edit.text,'',false);
    this.selectionChanged(n,s0,e0);
  }
  /** Cancel (Esc): restore the text and selection from before the composition. */
  cancel(node:number):void {
    const n=this.nodes[node]!,c=n.composition;if(c===null)return;
    const s0=n.selectionStart,e0=n.selectionEnd;
    this.fireEdit(node,'beforeinput',c.original,'insertCompositionText',true,c.start,c.end);
    n.value=n.value.substring(0,c.start)+c.original+n.value.substring(c.end);n.composition=null;this.select(n,c.anchor,c.focus);
    this.fireEdit(node,'compositionupdate',c.original,'',true);
    this.fireEdit(node,'input',c.original,'insertCompositionText',true);
    if(node===this.active)this.back.composition(false);
    this.fireEdit(node,'compositionend',c.original,'',false);
    this.selectionChanged(n,s0,e0);
  }
  /** Editing keys on a field (the virtual platform's key bindings, simplified): returns whether the key was an edit. */
  editKey(node:number,key:string,shift:boolean):boolean {
    const n=this.nodes[node]!;
    if(n.kind!=='input'&&n.kind!=='textarea')return false;
    if(n.composition!==null){
      if(key==='Escape'){this.cancel(node);return true;}
      if(key==='Enter'){this.commit(node,n.value.substring(n.composition.start,n.composition.end));return true;}
      return true;
    }
    const v=n.value,s=Math.min(n.selectionStart??v.length,v.length),e=Math.max(s,Math.min(n.selectionEnd??s,v.length));
    if(key==='ArrowLeft'||key==='ArrowRight'){
      const s0=n.selectionStart,e0=n.selectionEnd,left=key==='ArrowLeft';
      const anchor=n.direction==='backward'?e:s,focus=n.direction==='backward'?s:e;
      if(shift)this.select(n,anchor,left?prevGrapheme(v,focus):nextGrapheme(v,focus));
      else {const p=s!==e?(left?s:e):(left?prevGrapheme(v,s):nextGrapheme(v,s));this.select(n,p,p);}
      this.selectionChanged(n,s0,e0);return true;
    }
    if(!this.editable(node))return false;
    if(key==='Backspace'){this.userEdit(node,s===e?prevGrapheme(v,s):s,e,'','deleteContentBackward',true);return true;}
    if(key==='Delete'){this.userEdit(node,s,s===e?nextGrapheme(v,e):e,'','deleteContentForward',false);return true;}
    if(key==='Enter'){if(n.kind==='textarea')this.userEdit(node,s,e,'\n','insertLineBreak');return n.kind==='textarea';}
    if(key.length>0&&graphemeBoundaries(key).length===2&&key.charCodeAt(0)>=0x20){this.userEdit(node,s,e,key,'insertText');return true;}
    return false;
  }
  /** A keyboard or screen reader context menu request: contextmenu with button -1 (no pointer), as the native hosts send it. */
  fireMenuKey(node:number):TestEvent {
    const event=new TestEvent('contextmenu',this.element(node));event.button=-1;
    this.record('dispatch '+node+' contextmenu');this.dispatch(node,'contextmenu',event);this.semantics?.flush();return event;
  }
  /** A trackpad pinch sample as a WebKit GestureEvent (what Safari and the native host send). */
  gesture(node:number,kind:'gesturestart'|'gesturechange'|'gestureend',scale:number,rotation:number,options?:{clientX?:number;clientY?:number;canceled?:boolean}):TestEvent{
    const event=new TestEvent(kind,this.element(node));event.scale=scale;event.rotation=rotation;event.clientX=options?.clientX??0;event.clientY=options?.clientY??0;event.canceled=options?.canceled??false;
    this.record('dispatch '+node+' '+kind);this.dispatch(node,kind,event);return event;
  }
  fire(node:number,kind:UiEventName,key='',data:string|null=null,deltaY=0,relatedTarget:Element|null=null,shiftKey=false):TestEvent {
    const event=new TestEvent(kind,this.element(node),key,data,deltaY,relatedTarget);event.shiftKey=shiftKey;
    if(kind==='keydown'||kind==='keyup')event.isComposing=this.nodes[node]!.composition!==null;
    this.record('dispatch '+node+' '+kind);holding(()=>this.dispatch(node,kind,event));this.semantics?.flush();return event;
  }
}
