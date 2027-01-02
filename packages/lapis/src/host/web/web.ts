import { guard } from '../../runtime/callbacks.js';
import { currentOwner } from '../../signals/core.js';
import { activates, activationKey } from '../../a11y/roles.js';
import { shadowSlots } from '../../styling/palette.js';
import { WEB_SHADOW } from '../../styling/shadow-web.js';
import { webStyles } from '../../styling/style.js';
import type { StyleProperty, StyleValue } from '../../styling/style.js';
import { ResizeHub } from '../../runtime/resize.js';
import { acquireWebWindow, releaseWebWindow, webImages } from './web-window.js';
import type { WebWindow, WindowSource } from './web-window.js';
import { WindowState, windowStateOf } from '../../window/window.js';
import { ensureWindowRegistered, type Window } from '../../window/window-class.js';
import { missingNavigation } from '../../window/window-navigation.js';
import type { WindowOptions } from '../../window/surface.js';
import type { RenderRoot, RenderOptions } from '../../window/window.js';
import type { ThemeData } from '../../window/window.js';
declare function setTimeout(fn:()=>void,ms:number):number;
declare function clearTimeout(id:number):void;
import { iconPath } from '../native/icons.js';
import { WebPath, WebSvg, WebShape, WebDefs, cssClipPath } from './web-path.js';
import type { SvgDocument } from './web-path.js';
import { webClassStyle } from './web-classes.js';
import type { DOMRect, Element, Event } from '../../dom/dom-types.js';
import { Dispatcher } from '../../dom/events.js';
import { renderHost } from '../../runtime/runtime.js';
import type { Child } from '../../types.js';
import type { App } from '../../runtime/runtime.js';
import { MountHost, fitLength, placeArrow, placeBox, type Box } from '../protocol/contract.js';
import type { AnchorPlacement, ElementKind, UiEventName } from '../protocol/contract.js';
import { registerFrameRequester, motionValue, type MotionValue } from '../../motion/values.js';
import { currentWindowKeys, type WindowKeyEvent, type WindowKeys } from '../input/window-keys.js';
import { WebFieldFilters, webFieldAttribute } from './web-input.js';
import { canOpenWebWindow, openWebWindow } from './web-open.js';
import type { ImageSource } from '../../graphics/assets.js';

/** Run the callback once with the next frame's time in milliseconds and return a handle. */
export function requestAnimationFrame(callback: (time: number) => void): number {
  if (typeof globalThis.requestAnimationFrame === 'function') return globalThis.requestAnimationFrame(callback);
  return Number(setTimeout(() => callback(performance.now()), 16));
}

/** Cancel a pending frame callback. */
export function cancelAnimationFrame(handle: number): void {
  if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(handle);
  else clearTimeout(handle);
}

registerFrameRequester(requestAnimationFrame);
function setCss(node:BrowserNode,key:string,value:string):void {
  const style=node.style as unknown as {setProperty?:(key:string,value:string)=>void;removeProperty?:(key:string)=>void};
  if(value===''&&style.removeProperty)style.removeProperty(key);else if(style.setProperty)style.setProperty(key,value);else node.style[key]=value;
}
function isEditableWebNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as { isContentEditable?: boolean; localName?: string; tagName?: string };
  if (el.isContentEditable === true) return true;
  const tag = (el.localName ?? el.tagName ?? '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select';
}
function webWindowKeyEvent(type: 'keydown' | 'keyup', event: Event, target: BrowserNode | null): WindowKeyEvent {
  const e = event as Event & {
    key?: string; code?: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean;
    repeat?: boolean; isComposing?: boolean; composedPath?(): unknown[];
  };
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  let inTextInput = false;
  if (path.length > 0) {
    inTextInput = path.some(isEditableWebNode);
  } else {
    for (let current: BrowserNode | null = target; current !== null; current = current.parentNode) {
      if (isEditableWebNode(current)) { inTextInput = true; break; }
    }
  }
  return {
    type,
    key: e.key ?? '',
    code: e.code ?? '',
    ctrlKey: e.ctrlKey === true,
    altKey: e.altKey === true,
    shiftKey: e.shiftKey === true,
    metaKey: e.metaKey === true,
    repeat: e.repeat === true,
    isComposing: e.isComposing === true,
    inTextInput,
    get defaultPrevented(): boolean { return event.defaultPrevented; },
    preventDefault(): void { event.preventDefault(); },
  };
}
// Local platform interfaces keep lib.dom out of shared declarations.
interface SpringTransition extends ExitAnimation {
  transitionProperty: string;
  currentTime: number;
  pause(): void;
  finish(): void;
  effect: {
    getComputedTiming(): { iterations: number; duration: number; delay: number };
    updateTiming(options: {easing: string}): void;
  };
}
interface ExitAnimation {
  playState: string;
  timeline?: { constructor: { name: string } };
  effect?: { getComputedTiming(): { iterations: number }; getKeyframes?(): unknown };
  finished: Promise<unknown>;
}
export interface BrowserNode extends Element {
  getAnimations?(options?: { subtree: boolean }): ExitAnimation[];
  offsetParent?:BrowserNode|null; scrollLeft?:number; scrollTop?:number;
  offsetWidth?:number; offsetHeight?:number; clientLeft?:number; clientTop?:number;
  parentNode:BrowserNode|null; nextSibling:BrowserNode|null; childNodes:ArrayLike<BrowserNode>;
  textContent:string|null; className:string | {baseVal:string}; value:string; isConnected:boolean; nodeType?:number;
  hasAttribute(name:string):boolean; getAttribute?(name:string):string|null; localName?:string;
  style:{overflow:string;[key:string]:string}; ownerDocument:BrowserDocument;
  moveBefore?(child:BrowserNode,before:BrowserNode|null):void;
  insertBefore(child:BrowserNode,before:BrowserNode|null):void;removeChild(child:BrowserNode):void;
  setAttribute(name:string,value:string):void;removeAttribute(name:string):void;
  addEventListener(name:string,fn:(e:Event)=>void,options?:{capture?:boolean;passive?:boolean;once?:boolean}):void;
  removeEventListener(name:string,fn:(e:Event)=>void,options?:{capture?:boolean}):void;
}
interface WebImage {
  key: string | undefined;
  cancel?: (() => void) | undefined;
  release: (() => void) | undefined;
}
interface BrowserResize { observe(element:BrowserNode):void; unobserve(element:BrowserNode):void; disconnect():void }
export interface BrowserDocument {
  activeElement?:BrowserNode|null; visibilityState?:string; hasFocus?():boolean; documentElement?:BrowserNode; head?:BrowserNode|null;
  addEventListener?(name:string,fn:(event:never)=>void,options?:{capture?:boolean}):void;removeEventListener?(name:string,fn:(event:never)=>void,options?:{capture?:boolean}):void;createElement(tag:string):BrowserNode;createElementNS(ns:string,tag:string):BrowserNode;createTextNode(text:string):BrowserNode;body:BrowserNode;defaultView:(WindowSource & {requestAnimationFrame(fn:(t:number)=>void):number; ResizeObserver?:new(fn:(entries:{target:BrowserNode;contentRect:DOMRect}[])=>void)=>BrowserResize})|null}
/** `inert`: while a modal blocks the page, the nodes marked for it. */
interface WebLayers {root:BrowserNode;hierarchy:BrowserNode;top:BrowserNode;style:BrowserNode;inert?:Set<BrowserNode>|undefined}
class RootListener {constructor(readonly root:BrowserNode,readonly kind:UiEventName,readonly handler:(e:Event)=>void) {}}
/** Form controls: the browser handles their disabled state and focusability itself. */
function formElement(node:BrowserNode):boolean { const tag=node.localName; return tag==='button'||tag==='input'||tag==='textarea'||tag==='select'||tag==='a'; }
/** A click reaches enabled descendants and stops before the first disabled element, as in native dispatchEvent. */
function clickDisabled(n:BrowserNode):boolean {
  return (n.hasAttribute?.('disabled')&&!formElement(n))||n.getAttribute?.('aria-disabled')==='true';
}
const pageLanguages = new WeakMap<BrowserNode, string | null>();
export class WebHost extends MountHost<BrowserNode> {
  override setLanguage(tag: string): void {
    const html = this.root.ownerDocument.documentElement;
    if (!html) return;
    const original = pageLanguages.get(html);
    if (tag) {
      if (original === undefined) pageLanguages.set(html, html.getAttribute?.('lang') ?? null);
      html.setAttribute('lang', tag);
    } else if (original !== undefined) {
      pageLanguages.delete(html);
      if (original === null) html.removeAttribute('lang'); else html.setAttribute('lang', original);
    }
  }
  override setMenuBar(_items: readonly import('../native/native-menu.js').NativeMenuItem[], _select: (id: string) => void): () => void {
    return () => {};
  }
  consumePointer(id: number): void { this.events.dismissed.swallow(id); }
  readonly resize = new ResizeHub(()=>this.queueResize());
  private resizeQueued=false;
  private disposed=false;
  private queueResize():void {
    if(this.resizeQueued)return;this.resizeQueued=true;
    Promise.resolve().then(()=>{this.resizeQueued=false;this.deliverResize();});
  }
  private deliverResize():void {
    if(this.disposed)return;
    this.resizeRounds+=this.resize.flush(4-this.resizeRounds);
    if(!this.resizeFrame){this.resizeFrame=true;const win=this.root.ownerDocument.defaultView;const reset=():void=>{
      // The last frame used up its rounds: what is still undelivered goes out now.
      const spent=this.resizeRounds>=4;this.resizeFrame=false;this.resizeRounds=0;if(spent&&win)this.deliverResize();
    };if(win)win.requestAnimationFrame(reset);else reset();}
  }
  private resizeRounds=0;
  private resizeFrame=false;
  private browserResize: BrowserResize | undefined;
  private webWindow: WebWindow | undefined;
  createWindow(options:RenderOptions):WindowState {
    ensureWindowRegistered();
    const doc=this.root.ownerDocument, win=doc.defaultView;
    if(!win){
      if(this.attachedWindow){
        const state=windowStateOf(this.attachedWindow);
        state.bindSurface(()=>doc.body,()=>this.layers().top,missingNavigation);
        return state;
      }
      return new WindowState(options,()=>doc.body,()=>this.layers().top,missingNavigation);
    }
    this.webWindow=acquireWebWindow(win,doc,options,()=>doc.body,()=>this.layers().top,this.attachedWindow);
    if(win.ResizeObserver)this.browserResize=new win.ResizeObserver(entries=>{
      if(entries.some(entry=>entry.target.isConnected&&!this.exiting.has(entry.target)&&(entry.contentRect.width!==0||entry.contentRect.height!==0))) {
        this.deliverResize();
      }
    });
    return this.webWindow.state;
  }
  override themeContainer(parent:BrowserNode,before:BrowserNode|null):BrowserNode {
    const node=this.root.ownerDocument.createElement('div');node.style.display='contents';parent.insertBefore(node,before);return node;
  }
  /** dark: rules and semantic colors read --lapis-color-scheme; an explicit setting overrides prefers-color-scheme at the document root. */
  override setColorScheme(setting:'light'|'dark'|'system',_resolved?:'light'|'dark'):void {
    const doc=this.root.ownerDocument, element=doc.documentElement;
    if(!element)return;
    if(setting==='system')element.removeAttribute('data-lapis-color-scheme');else element.setAttribute('data-lapis-color-scheme',setting);
  }
  private readonly images = new Map<BrowserNode, WebImage>();
  private localImages: ReturnType<typeof webImages> | undefined;
  private releaseImage(node: BrowserNode): void {
    const previous = this.images.get(node);
    this.images.delete(node);
    previous?.cancel?.();
    previous?.release?.();
  }
  override setFilters(node: BrowserNode, rules: readonly import('../../text-input/filters.js').InputFilter[]): void { this.fieldFilters.set(node, rules); }
  override imageSource(node: BrowserNode, src: ImageSource | undefined): void {
    if (src === undefined || typeof src === 'string' || src instanceof Blob) {
      this.releaseImage(node);
      if (src === undefined) return node.removeAttribute('src');
      if (typeof src === 'string') return node.setAttribute('src', src);
      const url = URL.createObjectURL(src);
      this.images.set(node, { key: undefined, release: () => URL.revokeObjectURL(url) });
      return node.setAttribute('src', url);
    }
    const queue = this.webWindow?.images ?? (this.localImages ??= webImages(this.root.ownerDocument.defaultView));
    const key = src.key, previous = this.images.get(node);
    if (previous?.key === key) { queue.touch(key); return; }
    // Cancel the request, but keep the displayed object URL alive until replacement.
    previous?.cancel?.();
    const image: WebImage = { key, release: previous?.release };
    this.images.set(node, image);
    const failed = (): void => {
      queue.forget(key);
      if (this.images.get(node) === image) this.imageSource(node, undefined);
    };
    image.cancel = queue.request(src, url => {
      if (url === undefined) {
        this.imageSource(node, undefined);
        (node as unknown as EventTarget).dispatchEvent(new globalThis.Event('error'));
      } else {
        image.release?.();
        const release = image.cancel; // Synchronous cache hits need no release.
        image.cancel = undefined;
        image.release = () => { release?.(); node.removeEventListener('error', failed); };
        node.addEventListener('error', failed);
        node.setAttribute('src', url);
      }
    });
  }
  private readonly themeVars = new WeakMap<BrowserNode, Map<string,string>>();
  override setTheme(node:BrowserNode,value:ThemeData,scheme:'light'|'dark'):void {
    const previous=this.themeVars.get(node), next=new Map<string,string>();
    next.set('--lapis-color-scheme',scheme);
    if(previous?.get('--lapis-color-scheme')!==scheme)node.className=scheme==='dark'?'dark':'';
    for(const [namespace,tokens] of Object.entries(value)) for(const [key,token] of Object.entries(tokens)) {
      const name='--'+(namespace==='colors'?'color':namespace)+'-'+key;
      const text=namespace==='shadow' ? WEB_SHADOW.get(shadowSlots.findIndex(slot=>slot===token)) ?? String(token)
        : typeof token==='number'?token+'px':typeof token==='string'?token:(token as {light:string;dark:string})[scheme];
      next.set(name,text);
    }
    if(previous)for(const name of previous.keys())if(!next.has(name))setCss(node,name,'');
    for(const [name,text] of next)if(previous?.get(name)!==text)setCss(node,name,text);
    this.themeVars.set(node,next);
  }
  private readonly events:Dispatcher<BrowserNode>;
  private readonly listeners:RootListener[]=[];
  private readonly roots:BrowserNode[];
  private readonly kinds:UiEventName[]=[];
  private readonly styles=new Map<BrowserNode,Partial<Record<StyleProperty,StyleValue>>>();
  private readonly icons=new Map<BrowserNode,BrowserNode>();
  /** <Path> elements (an inline <svg> with one <path>), phase 2 <Svg> and its shapes */
  private readonly paths=new Map<BrowserNode,WebPath|WebSvg|WebShape>();
  /** Gradient / clip-path definitions (one hidden <svg> per document) and HTML elements' clipPath */
  private readonly cssClips=new Map<BrowserNode,{d:string|null;rule:string|null}>();
  private defs():WebDefs{return WebDefs.of(this.root.ownerDocument as unknown as SvgDocument);}
  private readonly exiting=new Set<BrowserNode>();
  private readonly lists=new WeakSet<BrowserNode>();
  private ownLayers:WebLayers|undefined;
  private readonly inertMarked=new Set<BrowserNode>();
  private readonly fieldFilters=new WebFieldFilters();
  private readonly bounce = new WeakMap<BrowserNode,number>();
  private readonly springs = new WeakMap<BrowserNode, Map<string,MotionValue>>();
  // Keep interpolation in the browser (including colors and transforms). ScriptCore drives
  // the transition clock. A reversed transition traverses the remaining distance backwards.
  private readonly transitionRun = (event:Event):void => {
    const node = event.target as BrowserNode;
    const key = (event as Event & {propertyName:string}).propertyName;
    const bounce = this.bounce.get(node);
    if (bounce === undefined || !node.getAnimations) return;
    const animation = node.getAnimations({subtree:false}).find(a => (a as SpringTransition).transitionProperty === key) as SpringTransition | undefined;
    if (!animation || animation.playState !== 'running') return;
    const {duration,delay} = animation.effect.getComputedTiming();
    if (!(duration > 0)) return;
    const active = this.springs.get(node) ?? new Map<string,MotionValue>();
    this.springs.set(node,active);
    const prior = active.get(key);
    const velocity = prior ? -prior.velocity / Math.max(0.01,prior.peek()) : 0;
    prior?.stop();
    const value = motionValue(Math.max(0,(animation.currentTime-delay)/duration));
    active.set(key,value);
    const wait = Math.max(0,delay-animation.currentTime);
    animation.pause();
    animation.effect.updateTiming({easing:'linear'});
    // Outside the active time interval the browser discards the effect.
    // Keep the clock inside it and extrapolate via CSS easing output instead.
    let extrapolating = false;
    const subscription = value.subscribe(v => {
      const outside = v < 0 || v > 1;
      if (outside || extrapolating) animation.effect.updateTiming({easing:outside ? `linear(${v},${v})` : 'linear'});
      animation.currentTime = delay+(outside ? 0.5 : v)*duration;
      extrapolating = outside;
    });
    const clear = () => {
      subscription.unsubscribe();
      value.dispose();
      if (active.get(key) === value) active.delete(key);
    };
    void animation.finished.then(clear,clear);
    const omega = 2*Math.PI/(1.2*duration/1000);
    const damping = 2*omega*Math.max(.05,Math.min(1,1-bounce));
    void value.animateTo(1,{type:'spring',stiffness:omega*omega,damping,velocity,delay:wait/1000})
      .then(done => { if (done && active.get(key) === value) animation.finish(); });
  };
  private readonly windowKeys: WindowKeys;
  private readonly stopWindowKeys: () => void;
  constructor(readonly root:BrowserNode, private readonly attachedWindow?: Window) {
    super();this.roots=[root];this.events=new Dispatcher(n=>n.parentNode,n=>n,()=>this.context?.owner?.disposed===true);
    root.addEventListener('transitionrun',this.transitionRun,{capture:true});
    this.windowKeys = currentWindowKeys();
    const syncKeys = (): void => { if (this.windowKeys.size > 0) { this.ensureListener('keydown'); this.ensureListener('keyup'); } };
    syncKeys();
    this.stopWindowKeys = this.windowKeys.watch(syncKeys);
  }
  detach(node: BrowserNode): void { node.parentNode?.removeChild(node); }
  hasFocus(node: BrowserNode): boolean {
    for (let current = this.root.ownerDocument.activeElement; current; current = current.parentNode) if (current === node) return true;
    return false;
  }
  override refocuses(node: BrowserNode): boolean {
    return !isEditableWebNode(node) || !this.root.ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)').matches;
  }
  watchFocus(callback: () => void): () => void {
    let alive = true;
    const focus = (): void => { callback(); };
    // During blur the browser has not yet installed relatedTarget as activeElement.
    const blur = (): void => { Promise.resolve().then(() => { if (alive) callback(); }); };
    this.root.addEventListener('focus', focus, { capture: true }); this.root.addEventListener('blur', blur, { capture: true });
    return () => { alive = false; this.root.removeEventListener('focus', focus, { capture: true }); this.root.removeEventListener('blur', blur, { capture: true }); };
  }
  now():number{return performance.now();}
  timer(fn:()=>void,ms:number):number{return setTimeout(()=>this.context?this.context.event(fn):fn(),ms);}
  cancelTimer(id:number):void{clearTimeout(id);}
  createElement(kind:ElementKind):BrowserNode {
    const tag=kind.startsWith('html:')?kind.slice(5):kind==='view'||kind==='scroll'?'div':kind==='text'?'span':kind==='image'?'img':kind==='link'?'a':kind;
    const sdoc=this.root.ownerDocument as unknown as SvgDocument;
    const vector=kind==='path'?WebPath.create(sdoc,this.defs()):kind==='svg'?new WebSvg(sdoc.createElementNS('http://www.w3.org/2000/svg','svg'),sdoc,this.defs()):
      kind.startsWith('svg:')?WebShape.create(sdoc,kind.slice(4),this.defs()):undefined;
    const element=vector?(vector instanceof WebShape?vector.node:vector.svg) as unknown as BrowserNode:kind==='icon'?this.root.ownerDocument.createElementNS('http://www.w3.org/2000/svg','svg'):this.root.ownerDocument.createElement(tag);
    if(vector)this.paths.set(element,vector);
    if(kind==='scroll')element.style.overflow='auto';
    // Every element carries data-lapis: the generated CSS sizes its border box by it (css.ts), as native does.
    // A Text is a span; the outermost one (a paragraph) is a block through the base layer (user classes win, being
    // unlayered), nested ones stay inline spans — the same as native
    if(kind==='text'){element.setAttribute('data-lapis','text');this.baseStyle();}
    else if(kind!=='link')element.setAttribute('data-lapis','');
    // A Link is an `a` (block when outermost, as a Text); without an href it is role="link" in the Tab order, and Enter
    // activates it (the browser does that only for a[href])
    if(kind==='link'){
      element.setAttribute('data-lapis','link');element.setAttribute('role','link');element.setAttribute('tabindex','0');
      this.linkDefaults.add(element);this.baseStyle();
      element.addEventListener('keydown',(e:Event)=>{
        const key=(e as unknown as {key?:string}).key;
        if(key==='Enter'&&!element.hasAttribute('href')&&element.getAttribute?.('aria-disabled')!=='true')(element as unknown as {click?():void}).click?.();
      });
    }
    if(kind==='icon') {
      element.setAttribute('viewBox','0 0 24 24'); element.setAttribute('fill','none');
      element.setAttribute('stroke','currentColor'); element.setAttribute('stroke-width','2');
      element.setAttribute('stroke-linecap','round'); element.setAttribute('stroke-linejoin','round');
      element.setAttribute('width','24'); element.setAttribute('height','24');
      const path=this.root.ownerDocument.createElementNS('http://www.w3.org/2000/svg','path');
      element.insertBefore(path,null);this.icons.set(element,path);
    }
    const focus=element.focus;
    element.focus=(options)=>{if(!this.exiting.has(element))focus.call(element,options);};
    const measure=element.getBoundingClientRect;
    Object.defineProperty(element,'getBoundingClientRect',{configurable:true,value:()=>{
      if(!element.isConnected)throw new Error('Cannot measure an unmounted element');
      return measure.call(element);
    }});
    this.resize.register(element,()=>{if(!element.isConnected||this.exiting.has(element))return false;const rect=element.getBoundingClientRect();return rect.width!==0||rect.height!==0;},()=>{
      // The layout size: a transform scales the client rect, and ResizeObserver says nothing when one changes. offsetWidth/Height are
      // rounded, so they are used only where the two differ by more than that.
      const rect=element.getBoundingClientRect(),{offsetWidth,offsetHeight}=element as BrowserNode;
      const layout=(offset:number|undefined,client:number):number=>offset===undefined||Math.abs(offset-client)<1?client:offset;
      const width=layout(offsetWidth,rect.width),height=layout(offsetHeight,rect.height);
      return {x:rect.x,y:rect.y,width,height,top:rect.top,left:rect.left,right:rect.left+width,bottom:rect.top+height,toJSON:()=>({width,height})};
    });
    this.browserResize?.observe(element);
    return element;
  }
  /** A real disabled attribute temporarily overrides the requested ARIA value. */
  private readonly requestedAriaDisabled=new WeakMap<BrowserNode,string>();
  /** Links with the default role, and the hrefs parked while links are disabled. */
  private readonly linkDefaults=new Set<BrowserNode>();
  private readonly linkHrefs=new Map<BrowserNode,string>();
  /** Elements whose tabindex roleTab wrote (an activation role's default is 0, as the native host's tabIndexOf), and the
   *  tabIndex of their own that elements have (it replaces the default). */
  private readonly roleTabStops=new WeakSet<BrowserNode>();
  private readonly explicitTabs=new WeakMap<BrowserNode,string>();
  /** After role / tabIndex / disabled changed: an activation role without its own tabIndex is a Tab stop, a disabled element never is
   *  (tabindex -1, aria-disabled). Form elements and links have their own rules. */
  private roleTab(node:BrowserNode):void {
    if(formElement(node)||node.getAttribute?.('data-lapis')==='link')return;
    const role=node.getAttribute?.('role')??null,disabled=node.hasAttribute('disabled');
    const want=disabled?'-1':this.explicitTabs.get(node)??(role!==null&&activates(role)?'0':null);
    if(want!==null){node.setAttribute('tabindex',want);this.roleTabStops.add(node);}
    else if(this.roleTabStops.delete(node))node.removeAttribute('tabindex');
  }
  private baseStyled=false;
  /** The base layer: written once into the document head (a document without a head gets none). */
  private baseStyle():void {
    if(this.baseStyled)return;this.baseStyled=true;
    const doc=this.root.ownerDocument as unknown as {head?:BrowserNode|null;createElement(tag:string):BrowserNode};
    if(!doc.head)return;
    const style=this.baseSheet=doc.createElement('style');
    // an inline component is the element itself, marked data-lapis-inline: inline-level, on the baseline, the
    // containing block of its absolute descendants. Its display class maps to the inline value (unlayered, specificity 0,2,0: above the
    // plain .flex / .block / .grid; a written display: none still hides it)
    style.textContent='@layer lapis-base{:where(:not([data-lapis="text"],[data-lapis="link"])>:is([data-lapis="text"],[data-lapis="link"])){display:block}'
      +':where([data-lapis-inline]){display:inline-block;vertical-align:baseline;position:relative}}'
      +'[data-lapis-inline].block{display:inline-block}[data-lapis-inline].flex{display:inline-flex}[data-lapis-inline].grid{display:inline-grid}';
    doc.head.insertBefore(style,null);
  }
  createText(text:string):BrowserNode {return this.root.ownerDocument.createTextNode(text);}
  children(node:BrowserNode):BrowserNode[] { return Array.from(node.childNodes); }
  next(node:BrowserNode):BrowserNode|null {return node.nextSibling;}
  connected(node:BrowserNode):boolean { return node.isConnected; }
  override relocate(parent:BrowserNode,child:BrowserNode,before:BrowserNode|null):void {
    // Atomic DOM move preserves focus and the active browser input method.
    if (!parent.moveBefore) throw new Error('RetainedSlot requires DOM moveBefore');
    parent.moveBefore(child,before);
  }
  insert(parent:BrowserNode,child:BrowserNode,before:BrowserNode|null):void {
    // App content appended to body stays below the layer roots.
    const layers=this.currentLayers();
    if(before===null&&layers&&parent===layers.root)before=layers.hierarchy;
    parent.insertBefore(child,before);
    if(layers?.inert&&parent===layers.root)this.blockContent(layers,child);
    // An element inside a Text / Link (not a Text or Link) is an inline component — no wrapper, just the mark
    if(child.nodeType===1){
      const host=parent.getAttribute?.('data-lapis'),own=child.getAttribute?.('data-lapis'),tag=child.localName;
      const inline=(host==='text'||host==='link')&&own!=='text'&&own!=='link';
      if(inline!==child.hasAttribute('data-lapis-inline')){if(inline)child.setAttribute('data-lapis-inline','');else child.removeAttribute('data-lapis-inline');this.inlineDisplay(child);}
    }
  }
  /** An inline component's written display becomes the inline one (flex → inline-flex, block → inline-block, grid → inline-grid). */
  private inlineDisplay(node:BrowserNode):void {
    const values=this.styles.get(node);
    const written=values?webStyles(values).display:undefined;
    if(written===undefined)return;
    const inline=node.hasAttribute('data-lapis-inline');
    node.style.display=inline&&(written==='flex'||written==='block'||written==='grid')?'inline-'+written:written;
  }
  private readonly restoreExit = new WeakMap<BrowserNode, () => void>();
  override cancelExit(node:BrowserNode):void {
    this.exiting.delete(node);
    this.restoreExit.get(node)?.();
    this.restoreExit.delete(node);
  }
  startExit(node:BrowserNode,mode:'sync'|'wait'|'popLayout'):void | Promise<void> {
    this.exiting.add(node);
    // Navigation owns detached holders alongside visible entries. Only connected
    // nodes can contribute a layout snapshot or a CSS exit to the group.
    if (!node.style || !node.isConnected) return;
    node.blur();
    if (!node.isConnected) return; // A synchronous blur handler can detach the subtree.
    const animations = () => node.getAnimations?.({subtree:true}) ?? [];
    const frames = (a:ExitAnimation) => JSON.stringify(a.effect?.getKeyframes?.());
    const before = new Map(animations().map(a => [a,frames(a)]));
    const inert = node.hasAttribute('inert');
    const keys = mode === 'popLayout' ? ['pointerEvents','position','width','height','left','top'] : ['pointerEvents'];
    const saved = keys.map(k => node.style[k] ?? '');
    this.restoreExit.set(node, () => {
      node.removeAttribute('data-ending');
      if (!inert) node.removeAttribute('inert');
      keys.forEach((k,i) => { node.style[k] = saved[i]!; });
    });
    if (mode === 'popLayout') {
      const rect=node.getBoundingClientRect(),parent=node.offsetParent,offset=parent?.getBoundingClientRect();
      node.style.position='absolute';node.style.width=rect.width+'px';node.style.height=rect.height+'px';
      node.style.left=(rect.left-(offset?.left??0)+(parent?.scrollLeft??0))+'px';
      node.style.top=(rect.top-(offset?.top??0)+(parent?.scrollTop??0))+'px';
    }
    node.style.pointerEvents='none';node.setAttribute('inert','');
    node.setAttribute('data-ending','');
    if (!node.isConnected) return;
    node.getBoundingClientRect();
    const waits = animations().filter(a => (!before.has(a) || before.get(a) !== frames(a))
      && a.playState !== 'paused' && a.effect?.getComputedTiming().iterations !== Infinity
      && a.timeline?.constructor.name !== 'ScrollTimeline').map(a => a.finished.catch((error:unknown) => {
        if ((error as {name?:string})?.name !== 'AbortError') throw error;
      }));
    if (waits.length) return Promise.all(waits).then(() => {});
  }
  remove(node:BrowserNode):void {this.exiting.delete(node);this.leaving.get(node)?.();this.leaving.delete(node);this.restoreExit.delete(node);if(node.nodeType===undefined||node.nodeType===1)this.browserResize?.unobserve(node);this.events.remove(node);this.icons.delete(node);this.releaseImage(node);this.paths.get(node)?.dispose();this.paths.delete(node);this.cssClips.delete(node);this.styles.delete(node);this.linkDefaults.delete(node);this.linkHrefs.delete(node);this.inertMarked.delete(node);node.parentNode?.removeChild(node);}
  setStyleValue(node:BrowserNode,property:StyleProperty,value:StyleValue):void {
    if(property==='animationName'&&typeof value==='number')throw new Error('Web animationName cannot consume native keyframe IDs; use motion components');
    const values=this.styles.get(node)??{};const previous=webStyles(values);
    values[property]=value;this.styles.set(node,values);const next=webStyles(values);
    const keys=[...new Set([...Object.keys(previous),...Object.keys(next)])].filter(key=>previous[key]!==next[key]&&!(key==='overflowAnchor'&&this.lists.has(node)));
    for(const key of keys)node.style[key]=next[key]??'';
    if(keys.includes('display')&&node.hasAttribute('data-lapis-inline'))this.inlineDisplay(node);
  }
  /** Script scroll bindings clamp a reader to its own range. */
  override scrollMax(node:BrowserNode,axis:number):number {
    const m=node as unknown as {scrollWidth?:number;scrollHeight?:number;clientWidth?:number;clientHeight?:number};
    const content=axis===0?m.scrollWidth:m.scrollHeight, box=axis===0?m.clientWidth:m.clientHeight;
    return content===undefined||box===undefined?Infinity:Math.max(0,content-box);
  }
  private timelineSeq=0;
  private timelineStyle:BrowserNode|undefined;
  private baseSheet:BrowserNode|undefined;
  private readonly keyframes=new Map<string,string>();
  /** Scroll timelines named on each container / in the root's timeline-scope (comma lists). */
  private readonly timelines=new Map<BrowserNode,{names:string[];axes:string[]}>();
  private readonly scoped:string[]=[];
  /**
   * A container's scroll mapped by transform() onto opacity / translate / scale / rotate becomes a CSS scroll-driven animation
   * (scroll-timeline on the container, animation-timeline + animation-range on the element, keyframes at the input stops), so the
   * browser runs it on its compositor with no script per frame. Null when the browser has no scroll-driven animations.
   */
  override scrollTimeline(node:BrowserNode,property:string,container:BrowserNode,axis:number,input:readonly number[],output:readonly number[]):(()=>void)|null {
    const doc=this.root.ownerDocument;
    const css=(doc.defaultView as unknown as {CSS?:{supports?:(property:string,value:string)=>boolean}}|null)?.CSS;
    if(!css?.supports?.('animation-timeline','scroll()')||input.length<2)return null;
    const declare=(v:number):string=>property==='opacity'?'opacity: '+v:property==='translateX'?'translate: '+v+'px 0px':property==='translateY'?'translate: 0px '+v+'px':property==='scale'?'scale: '+v:'rotate: '+v+'deg';
    const id=++this.timelineSeq, name='--lapis-scroll-'+id, frames='lapis-scroll-'+id;
    const lo=input[0]!, hi=input[input.length-1]!;
    let text='@keyframes '+frames+' {';
    for(let i=0;i<input.length;i++)text+=' '+((input[i]!-lo)/(hi-lo)*100)+'% { '+declare(output[i]!)+'; }';
    this.keyframes.set(frames,text+' }');this.writeKeyframes();
    const own=this.timelines.get(container)??{names:[],axes:[]};own.names.push(name);own.axes.push(axis===0?'x':'y');this.timelines.set(container,own);
    this.scoped.push(name);
    const apply=():void=>{
      setCss(container,'scroll-timeline-name',own.names.join(', '));setCss(container,'scroll-timeline-axis',own.axes.join(', '));
      setCss(this.root,'timeline-scope',this.scoped.join(', '));
    };
    apply();
    setCss(node,'animation',frames+' linear both');setCss(node,'animation-timeline',name);setCss(node,'animation-range',lo+'px '+hi+'px');
    return ()=>{
      this.keyframes.delete(frames);this.writeKeyframes();
      const k=own.names.indexOf(name);if(k>=0){own.names.splice(k,1);own.axes.splice(k,1);}
      if(own.names.length===0)this.timelines.delete(container);
      const j=this.scoped.indexOf(name);if(j>=0)this.scoped.splice(j,1);
      apply();
      for(const key of ['animation','animation-timeline','animation-range'])setCss(node,key,'');
    };
  }
  private writeKeyframes():void {
    const doc=this.root.ownerDocument;
    if(!this.timelineStyle){this.timelineStyle=doc.createElement('style');(doc.head??doc.body).insertBefore(this.timelineStyle,null);}
    this.timelineStyle.textContent=[...this.keyframes.values()].join('\n');
  }
  setText(node:BrowserNode,text:string):void {node.textContent=text;}
  setHitThrough(node:BrowserNode,through:boolean):void {if(!this.exiting.has(node))node.style.pointerEvents=through?'none':'auto';}
  setAttribute(node:BrowserNode,name:string,value:string|null):void {
    const link=node.getAttribute?.('data-lapis')==='link';
    const disabledAttribute=name==='disabled'||name==='aria-disabled';
    if((disabledAttribute&&(link||!formElement(node)))||(link&&(name==='href'||name==='role'||name==='tabIndex'))){
      const write=(attr:string,text:string|null):void=>{
        if(text===null)node.removeAttribute(attr);else node.setAttribute(attr,text);
      };
      if(name==='disabled')write(name,value);
      else if(name==='role'){
        if(value===null)this.linkDefaults.add(node);else this.linkDefaults.delete(node);
        write(name,value);
      }else if(name!=='href'){
        const requested=name==='aria-disabled'?this.requestedAriaDisabled:this.explicitTabs;
        if(value===null)requested.delete(node);else requested.set(node,value);
      }
      const disabled=node.hasAttribute('disabled'),aria=disabled?'true':this.requestedAriaDisabled.get(node)??null;
      write('aria-disabled',aria);
      if(!link){this.roleTab(node);return;}
      const requested=name==='href'?value:this.linkHrefs.get(node)??node.getAttribute?.('href')??null;
      if(aria==='true'&&requested!==null)this.linkHrefs.set(node,requested);else this.linkHrefs.delete(node);
      const href=aria==='true'?null:requested;
      write('href',href);
      if(this.linkDefaults.has(node))write('role',href===null?'link':null);
      write('tabindex',disabled?'-1':this.explicitTabs.get(node)??(href===null?'0':null));
      return;
    }
    if(name==='role'||name==='tabIndex'){
      if(name==='tabIndex'){if(value===null)this.explicitTabs.delete(node);else this.explicitTabs.set(node,value);}
      if(value!==null)node.setAttribute(name==='role'?name:'tabindex',value);
      else if(name==='role'||!this.roleTabStops.has(node))node.removeAttribute(name==='role'?name:'tabindex');
      this.roleTab(node);return;
    }
    // Lists anchor their rows in TS (model.restore + end pinning); browser anchoring would compensate twice.
    if(name==='data-lapis-list'){this.lists.add(node);node.style.overflowAnchor='none';}
    if(name==='class') {
      const style=webClassStyle(value??'');
      if(style.bounce===undefined)this.bounce.delete(node);else this.bounce.set(node,style.bounce);
      if(typeof node.className==='string')node.className=style.name;else node.className.baseVal=style.name;
      return;
    }
    const vector=this.paths.get(node);
    if(vector&&vector.set(name,value))return;
    // clipPath on an HTML element is CSS clip-path: path(…) (points from the border box)
    if(name==='clipPath'||name==='clipRule'){const c=this.cssClips.get(node)??{d:null,rule:null};if(name==='clipPath')c.d=value;else c.rule=value;this.cssClips.set(node,c);setCss(node,'clip-path',cssClipPath(c.d,c.rule));return;}
    const path=this.icons.get(node);
    if(path&&name==='name') {path.setAttribute('d',value===null?'':iconPath(value));return;}
    if(path&&name==='size') {node.setAttribute('width',value??'24');node.setAttribute('height',value??'24');return;}
    if(name==='value') {node.value=value??'';return;}
    // Uncontrolled initial value, filters on beforeinput, DOM attribute names.
    if(name==='defaultValue') {(node as unknown as {defaultValue:string}).defaultValue=value??'';return;}
    const mapped=webFieldAttribute(name,value);
    if(mapped) {if(mapped.value===null)node.removeAttribute(mapped.name);else node.setAttribute(mapped.name,mapped.value);return;}
    if(value===null)node.removeAttribute(name);else node.setAttribute(name,value);
  }
  private addRoot(root:BrowserNode):void {
    if(this.roots.includes(root))return;
    root.addEventListener('transitionrun',this.transitionRun,{capture:true});
    this.roots.push(root);for(const kind of this.kinds)this.delegate(root,kind);
  }
  private spaceTarget: BrowserNode | undefined;
  private activateRole(target: BrowserNode, kind: UiEventName, event: Event): void {
    if (kind !== 'keydown' && kind !== 'keyup') return;
    const key = event as import('../../dom/dom-types.js').KeyboardEvent;
    const armed = this.spaceTarget === target;
    if (kind === 'keyup' && key.key === ' ') { this.spaceTarget?.removeAttribute('data-active'); this.spaceTarget = undefined; }
    if (key.defaultPrevented || key.isComposing || !target.isConnected) return;
    const role = target.getAttribute?.('role');
    if (!role || !activates(role) ||
        target.localName === 'button' || target.localName === 'input' ||
        target.hasAttribute('disabled') || target.getAttribute?.('aria-disabled') === 'true') return;
    const action = activationKey(key.key, kind === 'keydown', armed);
    if (action === 'arm') {
      this.spaceTarget = target;
      // the active: variant while Space is held (browsers give :active to a real <button> only)
      target.setAttribute('data-active', '');
      key.preventDefault();
    } else if (action === 'click') {
      key.preventDefault();
      (target as BrowserNode & { click?(): void }).click?.();
    }
  }
  private delegate(root:BrowserNode,kind:UiEventName):void {
    const handler=(event:Event):void=>{
      if(this.exiting.has(event.target as BrowserNode))return;
      // Nested portal roots must dispatch exactly once.
      let ancestor=(event.target as BrowserNode|null);
      while(ancestor!==null && ancestor!==root) {if(this.roots.includes(ancestor))return;ancestor=ancestor.parentNode;}
      let stopped=false, immediate=false;
      const current=Object.getOwnPropertyDescriptor(event,'currentTarget');
      const stop=Object.getOwnPropertyDescriptor(event,'stopPropagation');
      const offX=Object.getOwnPropertyDescriptor(event,'offsetX');
      const offY=Object.getOwnPropertyDescriptor(event,'offsetY');
      const stopNow=Object.getOwnPropertyDescriptor(event,'stopImmediatePropagation');
      const originalNow=event.stopImmediatePropagation;
      Object.defineProperty(event,'stopImmediatePropagation',{configurable:true,value:()=>{immediate=stopped=true;originalNow.call(event);}});
      const original=event.stopPropagation;
      Object.defineProperty(event,'stopPropagation',{configurable:true,value:()=>{stopped=true;}});
      const hasCoords = 'clientX' in event;
      if (kind === 'wheel' && !('precise' in event)) {
        const w = event as unknown as { deltaMode?: number; deltaX?: number; deltaY?: number; ctrlKey?: boolean };
        const dy = w.deltaY ?? 0, dx = w.deltaX ?? 0;
        const precise = (w.deltaMode ?? 0) === 0 && (w.ctrlKey === true || !Number.isInteger(dy) || dx !== 0 || (dy !== 0 && Math.abs(dy) < 40));
        Object.defineProperty(event, 'precise', { configurable: true, value: precise });
        Object.defineProperty(event, 'phase', { configurable: true, value: 'none' });
      }
      const target=event.target as BrowserNode;
      const dispatch=():void=>this.events.dispatch(target,kind,{
        event,setCurrent:element=>{
          Object.defineProperty(event,'currentTarget',{configurable:true,value:element});
          if(hasCoords&&element!==null&&typeof element.getBoundingClientRect==='function'){
            const mouse=event as unknown as {clientX:number;clientY:number};
            Object.defineProperty(event,'offsetX',{configurable:true,get:()=>mouse.clientX-element.getBoundingClientRect().left});
            Object.defineProperty(event,'offsetY',{configurable:true,get:()=>mouse.clientY-element.getBoundingClientRect().top});
          }
        },stopped:()=>stopped,immediateStopped:()=>immediate,
        finish:()=>{
          if(current)Object.defineProperty(event,'currentTarget',current);else Reflect.deleteProperty(event,'currentTarget');
          if(stopNow)Object.defineProperty(event,'stopImmediatePropagation',stopNow);else Reflect.deleteProperty(event,'stopImmediatePropagation');
          if(stop)Object.defineProperty(event,'stopPropagation',stop);else Reflect.deleteProperty(event,'stopPropagation');
          if(hasCoords){
            if(offX)Object.defineProperty(event,'offsetX',offX);else Reflect.deleteProperty(event,'offsetX');
            if(offY)Object.defineProperty(event,'offsetY',offY);else Reflect.deleteProperty(event,'offsetY');
          }
        },
      },kind==='click'||kind==='dblclick'?clickDisabled:undefined);
      if(this.context)this.context.event(dispatch);else dispatch();
      // Stopping here, in the root's capture phase, would also cut the listeners on the target itself (press, context
      // menu, focus-within): the event is stopped after them.
      if(stopped&&!immediate)target.addEventListener(kind,(seen:Event):void=>{if(seen===event)original.call(event);},{once:true});
      if((kind==='keydown'||kind==='keyup')&&this.windowKeys.size>0) {
        const keyEvent=webWindowKeyEvent(kind,event,target);
        const deliver=():void=>this.windowKeys.dispatch(keyEvent);
        if(this.context)this.context.event(deliver);else deliver();
      }
      this.activateRole(target,kind,event);
    };
    root.addEventListener(kind,handler,{capture:true,passive:false});
    this.listeners.push(new RootListener(root,kind,handler));
  }
  listen(node:BrowserNode,kind:UiEventName,handler:(e:Event)=>void):void {
    this.events.listen(node,kind,handler);
    this.ensureListener(kind);
    if (kind === 'click') { this.ensureListener('keydown'); this.ensureListener('keyup'); }
  }
  private ensureListener(kind: UiEventName): void {
    if(!this.kinds.includes(kind)) {this.kinds.push(kind);for(const root of this.roots)this.delegate(root,kind);}
  }
  element(node:BrowserNode):Element {return node;}
  target(element:Element):BrowserNode {const node=element as BrowserNode;this.addRoot(node);return node;}
  /** Fixed full-window layer roots at the end of body, shared by every render of the window. */
  layers():WebLayers {
    let roots=this.currentLayers();
    if(!roots) {
      const doc=this.root.ownerDocument;
      const make=(z:string):BrowserNode=>{
        const node=doc.createElement('div');
        for(const [key,value] of [['position','fixed'],['top','0'],['right','0'],['bottom','0'],['left','0'],['pointerEvents','none'],['zIndex',z]] as const)node.style[key]=value;
        node.setAttribute('data-lapis-layer-root','');doc.body.insertBefore(node,null);return node;
      };
      // Layer containers pass hits through; their content takes hits again (zero specificity, so user classes win).
      const style=doc.createElement('style');style.textContent=':where([data-lapis-layer])>*{pointer-events:auto}';(doc.head??doc.body).insertBefore(style,null);
      const made:WebLayers={root:doc.body,hierarchy:make('2147483646'),top:make('2147483647'),style};roots=made;
      const cleanup=():void=>{for(const node of [made.hierarchy,made.top,made.style])node.parentNode?.removeChild(node);};
      if(this.webWindow){this.webWindow.layers=made;this.webWindow.keep('layers',cleanup);}else{this.ownLayers=made;this.dropLayers=cleanup;}
    }
    this.addRoot(roots.hierarchy);this.addRoot(roots.top);
    return roots;
  }
  private dropLayers:(()=>void)|undefined;
  private currentLayers():WebLayers|undefined {return this.webWindow?this.webWindow.layers as WebLayers|undefined:this.ownLayers;}
  hasLayers():boolean {return this.currentLayers()!==undefined;}
  createLayer():BrowserNode {
    const node=this.root.ownerDocument.createElement('div');
    for(const [key,value] of [['position','absolute'],['top','0'],['right','0'],['bottom','0'],['left','0'],['pointerEvents','none']] as const)node.style[key]=value;
    node.setAttribute('data-lapis-layer','');return node;
  }
  setInert(node:BrowserNode,inert:boolean):void {
    if(node.nodeType!==undefined&&node.nodeType!==1)return;
    if(inert){if(!node.hasAttribute('inert')){node.setAttribute('inert','');this.inertMarked.add(node);}}
    else if(this.inertMarked.delete(node))node.removeAttribute('inert');
  }
  setContentInert(inert:boolean):void {
    if(inert){const layers=this.layers();layers.inert=new Set();for(const node of Array.from(layers.root.childNodes))this.blockContent(layers,node);return;}
    const layers=this.currentLayers();
    for(const node of layers?.inert??[])node.removeAttribute('inert');
    if(layers)layers.inert=undefined;
  }
  private blockContent(layers:WebLayers,node:BrowserNode):void {
    if(node===layers.hierarchy||node===layers.top||node===layers.style||node.nodeType!==undefined&&node.nodeType!==1||node.hasAttribute('inert'))return;
    node.setAttribute('inert','');layers.inert!.add(node);
  }
  focused():BrowserNode|null {const doc=this.root.ownerDocument,node=doc.activeElement;return node&&node!==doc.body?node:null;}
  focusShown():boolean {return (this.root.ownerDocument.activeElement as {matches?(selector:string):boolean}|null)?.matches?.(':focus-visible')===true;}
  tabOrder(node:BrowserNode):BrowserNode[] {
    // Browser sequential navigation: positive tabindex first (ascending, ties in tree order), then 0 in tree order
    const out:BrowserNode[]=[],positive:{n:BrowserNode;tab:number}[]=[];
    const win=this.root.ownerDocument.defaultView;
    const visit=(n:BrowserNode):void=>{
      if(n.nodeType!==undefined&&n.nodeType!==1)return;
      if(n.hasAttribute('inert')||this.exiting.has(n))return;
      const css=win?.getComputedStyle?.(n);
      if(css?.display==='none')return;
      const tab=n.getAttribute?.('tabindex')??n.getAttribute?.('tabIndex')??null,tag=n.localName;
      const natural=tag==='button'||tag==='input'||tag==='textarea'||tag==='select'||(tag==='a'&&n.hasAttribute('href'));
      // A hidden element takes no focus; its children may be visible again.
      if(css?.visibility!=='hidden'&&!n.hasAttribute('disabled')&&(tab===null?natural:Number(tab)>=0)){if(tab!==null&&Number(tab)>0)positive.push({n,tab:Number(tab)});else out.push(n);}
      for(const child of Array.from(n.childNodes))visit(child);
    };
    if(node.isConnected)visit(node);
    return [...positive.sort((a,b)=>a.tab-b.tab).map(e=>e.n),...out];
  }
  /** CSS anchor positioning where the browser has it (position-area, flip through position-try-fallbacks; shift and the edge padding
   *  have no CSS equivalent there), otherwise the TS placement (placeBox) on attach, scroll and resize; a rectangle target is no
   *  element, so it always takes placeBox. The browser does not tell which fallback it chose: the side is read from the boxes.
   *  `fit`: the limit is an inline maximum set here, on attach and resize and once a scroll has stopped; the side is chosen with it. */
  anchor(node:BrowserNode,target:BrowserNode|null,p:AnchorPlacement,onSide:(side:AnchorPlacement['side'])=>void,rect?:()=>Box):()=>void {
    const css=(globalThis as {CSS?:{supports?(text:string):boolean}}).CSS,style=node.style;
    const win=this.root.ownerDocument.defaultView as (BrowserDocument['defaultView']&{addEventListener?(name:string,fn:()=>void,options?:{capture?:boolean;passive?:boolean}):void;removeEventListener?(name:string,fn:()=>void,options?:{capture?:boolean}):void})|null;
    const vertical=p.side==='top'||p.side==='bottom',length=vertical?'maxHeight':'maxWidth',box=():Box=>rect===undefined?target!.getBoundingClientRect():rect();
    // The on-screen keyboard covers the window without resizing it; a pinch zoom is not a smaller window.
    const visual=p.fit?win?.visualViewport:undefined;
    const height=():number=>{const all=win?.innerHeight??0;return visual&&(visual.scale??1)===1?Math.min(all,visual.offsetTop+visual.height):all;};
    const placed=():ReturnType<typeof placeBox>=>{
      const own=node.getBoundingClientRect();
      // An opening animation scales the box; whether it fits is a matter of its own size.
      const [w,h]=p.fit?[node.offsetWidth??own.width,node.offsetHeight??own.height]:[own.width,own.height];
      return placeBox(box(),w,h,win?.innerWidth??0,height(),p);
    };
    let place=():AnchorPlacement['side']=>{
      const q=placed();
      style.left=q.x+'px';style.top=q.y+'px';
      return q.side;
    },clear=():void=>{},turn=(_side:AnchorPlacement['side']):void=>{};
    style.position='fixed';
    if(target!==null&&rect===undefined&&css?.supports?.('anchor-name: --lapis')) {
      const named=this.anchorNames.get(target)??{name:'--lapis-anchor-'+(++this.anchorCount),users:0},name=named.name;
      this.anchorNames.set(target,named);named.users++;
      const span=p.align==='center'?'':' '+(vertical?(p.align==='start'?'span-right':'span-left'):(p.align==='start'?'span-bottom':'span-top'));
      const margins={bottom:'marginTop',top:'marginBottom',right:'marginLeft',left:'marginRight'} as const;
      let margin:typeof margins[AnchorPlacement['side']]|undefined;
      turn=side=>{
        if(margin===margins[side])return;
        if(margin!==undefined)style[margin]='';
        style.positionArea=side+span;style[margin=margins[side]]=p.offset+'px';
      };
      target.style.anchorName=name;style.positionAnchor=name;turn(p.side);
      style.positionTryFallbacks=p.flip?(vertical?'flip-block':'flip-inline'):'';
      place=()=>{
        const own=node.getBoundingClientRect(),to=target.getBoundingClientRect();
        const past=vertical?own.y+own.height/2-to.y-to.height/2:own.x+own.width/2-to.x-to.width/2;
        return past===0?p.side:vertical?(past<0?'top':'bottom'):past<0?'left':'right';
      };
      clear=()=>{if(--named.users===0){this.anchorNames.delete(target);target.style.anchorName='';}for(const key of ['positionAnchor','positionArea','positionTryFallbacks',margin!])style[key]='';};
    }
    // The author's own maximum (`max`: inline, `own`, or from a class) still holds; it is read again when the window changes.
    let written:string|undefined,own='',max:string|undefined,edges=0;
    const release=():void=>{if(written!==undefined&&style[length]===written)style[length]=own;written=undefined;};
    const limit=(read:boolean):void=>{
      if(!p.fit||!live())return;
      if(read||style[length]!==written){
        release();own=style[length]??'';
        const now=win?.getComputedStyle?.(node),px=(...parts:(string|undefined)[]):number=>parts.reduce((sum,part)=>sum+(parseFloat(part??'')||0),0);
        max=now?.[length];
        // The room is for the whole box; the maximum of a content-box is without its padding and border.
        edges=now?.boxSizing!=='content-box'?0:vertical?px(now.paddingTop,now.paddingBottom,now.borderTopWidth,now.borderBottomWidth):px(now.paddingLeft,now.paddingRight,now.borderLeftWidth,now.borderRightWidth);
      }
      const room=Math.max(0,fitLength(box(),win?.innerWidth??0,height(),p)-edges)+'px';
      style[length]=max&&max!=='none'?'min('+max+', '+room+')':room;written=style[length];
      turn(placed().side);
    };
    const anchored={side:p.side,box},owner=currentOwner();
    this.anchored.set(node,anchored);
    const live=():boolean=>this.anchored.get(node)===anchored&&node.isConnected&&(target===null||target.isConnected);
    const update=():void=>{
      if(!live())return;
      const side=place();
      if(side!==anchored.side){anchored.side=side;guard(()=>{if(this.context)this.context.event(()=>onSide(side));else onSide(side);},owner);}
      this.arrows.get(node)?.();
    };
    const settle=():void=>{limit(false);update();},resized=():void=>{limit(true);update();};
    let stopped:number|undefined;
    const scrolled=():void=>{update();if(p.fit){if(stopped!==undefined)clearTimeout(stopped);stopped=setTimeout(settle,100);}};
    resized();
    win?.addEventListener?.('scroll',scrolled,{capture:true,passive:true});win?.addEventListener?.('resize',resized);visual?.addEventListener?.('resize',resized);
    const sizes=win?.ResizeObserver&&new win.ResizeObserver(settle);
    sizes?.observe(node);if(target!==null)sizes?.observe(target);
    // The boxes of an opening animation are scaled: place again at its end.
    for(const animation of node.getAnimations?.()??[])void animation.finished.then(settle,()=>{});
    return ()=>{
      win?.removeEventListener?.('scroll',scrolled,{capture:true});win?.removeEventListener?.('resize',resized);visual?.removeEventListener?.('resize',resized);sizes?.disconnect();
      if(stopped!==undefined)clearTimeout(stopped);
      if(this.anchored.get(node)===anchored)this.anchored.delete(node);
      const drop=():void=>{release();clear();};
      if(this.exiting.has(node))this.leaving.set(node,drop);else drop();
    };
  }
  /** Overlays whose anchor ended while they exit: they keep their place and size until they are removed. */
  private readonly leaving=new Map<BrowserNode,()=>void>();
  /** Anchored nodes: the side each one is on and its target box; and the arrow placed with it. */
  private readonly anchored=new Map<BrowserNode,{side:AnchorPlacement['side'];box:()=>Box}>();
  private readonly arrows=new Map<BrowserNode,()=>void>();
  anchorArrow(node:BrowserNode,overlay:BrowserNode):()=>void {
    const style=node.style,win=this.root.ownerDocument.defaultView;
    const update=():void=>{
      const anchored=this.anchored.get(overlay);
      if(anchored===undefined||!node.isConnected)return;
      // Placed in window coordinates, written in those of the positioned ancestor (both scaled while an animation runs).
      const box=overlay.getBoundingClientRect(),cover=node.getBoundingClientRect(),scale=overlay.offsetWidth?box.width/overlay.offsetWidth:1;
      const size=[(node.offsetWidth??cover.width/scale)*scale,(node.offsetHeight??cover.height/scale)*scale] as const;
      const css=win?.getComputedStyle?.(overlay);
      const radius=(text:string|undefined):number=>(parseFloat(text??'')||0)*scale;
      const at=placeArrow(box,anchored.box(),anchored.side,[radius(css?.borderTopLeftRadius),radius(css?.borderTopRightRadius),radius(css?.borderBottomRightRadius),radius(css?.borderBottomLeftRadius)],size,[cover.width,cover.height]);
      const frame=node.offsetParent??overlay,origin=frame.getBoundingClientRect();
      style.left=(at.x-origin.x)/scale-(frame.clientLeft??0)+(frame.scrollLeft??0)+'px';
      style.top=(at.y-origin.y)/scale-(frame.clientTop??0)+(frame.scrollTop??0)+'px';
    };
    style.position='absolute';
    this.arrows.set(overlay,update);
    update();
    return ()=>{if(this.arrows.get(overlay)===update)this.arrows.delete(overlay);};
  }
  /** Targets of CSS anchored nodes: the overlays on one target share its name. */
  private readonly anchorNames=new Map<BrowserNode,{name:string;users:number}>();
  private anchorCount=0;
  measure(node:BrowserNode):DOMRect {if(!node.isConnected)throw new Error('Cannot measure an unmounted element');return node.getBoundingClientRect();}
  requestFrame(fn:(t:number)=>void):void {this.root.ownerDocument.defaultView!.requestAnimationFrame(fn);}
  dispose():void {
    for (const node of this.images.keys()) this.releaseImage(node);
    this.localImages?.dispose();
    this.disposed=true;
    this.stopWindowKeys();
    this.browserResize?.disconnect();this.resize.dispose();
    for(const listener of this.listeners)listener.root.removeEventListener(listener.kind,listener.handler,{capture:true});
    for (const root of this.roots) root.removeEventListener('transitionrun',this.transitionRun,{capture:true});
    this.listeners.length=0;
    this.dropLayers?.();this.dropLayers=undefined;this.ownLayers=undefined;
    for(const sheet of [this.baseSheet,this.timelineStyle])sheet?.parentNode?.removeChild(sheet);
    if(this.webWindow){releaseWebWindow(this.webWindow);this.webWindow=undefined;}
  }
}
export function renderSelected(fn: () => Child, target: Element, options?: RenderOptions): App {
  if (!(target as BrowserNode)?.ownerDocument) throw new TypeError('Web render requires a DOM target');
  const root = target as BrowserNode;
  return renderHost(fn, new WebHost(root), root, options);
}
export function canOpenHostWindow(): boolean {
  return canOpenWebWindow();
}
export function openHostWindow(win: Window, view: (win: Window) => Child, options: WindowOptions, explicitView: boolean): void {
  openWebWindow((root, attached) => new WebHost(root, attached), win, view, options, explicitView);
}
export function renderNativeTest(): never { throw new Error('renderNativeTest requires the native Lapis runtime'); }
