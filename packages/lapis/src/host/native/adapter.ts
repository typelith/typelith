import { hapticKinds, type HapticKind, type NativeMenuItem } from './native-menu.js';
import { slotOf } from "../protocol/segments.js";
import { publishTables } from './hot-tables.js';
/** The UI contract backed by the existing lith:native:lapis host. No layout engine lives here. */
import * as native from 'lith:native:lapis';
import { installRefresh } from '../../runtime/runtime.js';
import { LocalState } from '../../signals/refresh.js';
import * as D from './session.js';
import * as I from '../input/input.js';
import * as S from '../input/scroll.js';
import * as O from '../window/geometry.js';
import { getLiveNativeSessions, getNativeHost, getNativeSession, NodeListeners, withSurface } from './native.js';
import { registerImages, imageAddress, refreshAssetRevisions } from '../resources/image.js';
import { setPathAttribute, setPathBound, forgetPath, registerShape, setClipAttribute } from './path-native.js';
import { ResizeObserver as HostResizeObserver } from '../window/resize.js';
import { requestAnimationFrame, frameNow } from '../window/raf.js';
import { ensureStyleTable, NodeStyle } from '../../styling/native-style.js';
import { M_PX, STYLE_FIELDS } from '../../generated/style-fields.js';
import { nativeStyleTable } from '../../generated/style-table.js';
import { ResizeHub } from '../../runtime/resize.js';
import {
  attrId, attrName, FIXED_ATTRS, ATTR_CLASS, ATTR_CLIP_PATH, ATTR_CLIP_RULE, ATTR_DEFAULT_VALUE, ATTR_DISABLED, ATTR_HORIZONTAL,
  ATTR_KEYBOARD_AVOIDANCE, ATTR_MAX_LENGTH, ATTR_NAME, ATTR_PLACEHOLDER, ATTR_READ_ONLY, ATTR_SIZE, ATTR_TAB_INDEX, ATTR_TYPE, ATTR_VALUE,
} from '../../dom/attr-ids.js';
import { WindowState, windowStateOf } from '../../window/window.js';
import { ensureWindowRegistered, type Window } from '../../window/window-class.js';
import type { RenderRoot, RenderOptions } from '../../window/window.js';
import type { Element, DOMRect, Event, ListAlign } from '../../dom/dom-types.js';
import { NativeAnchor } from '../window/anchors.js';
import { MountHost, type AnchorPlacement, type Box, type ElementKind, type UiEventName } from '../protocol/contract.js';
import { INTERACTIVE, Listener } from '../../dom/events.js';
import type { StyleProperty, StyleValue } from '../../styling/style.js';
import { eventCode, type GestureInit } from '../protocol/dispatch.js';
import { EditKind as K, OpenKind } from "../protocol/ui-commit.gen.js";
import { EditSessionClient } from "./surface-client.js";
import { TextInputMirror, ORIGIN_PROGRAM } from '../../text-input/index.js';
import { getSelection, setSelectionColor, selectedText } from '../input/selection.js';
import { batch, bindingEffect, currentOwner, dispatch } from '../../signals/core.js';
import { guard } from '../../runtime/callbacks.js';
import { lexicalTheme } from '../../styling/theme.js';
import { defaultTheme } from '../../styling/default-theme.js';
import { semanticColors, radiusSlots, shadowSlots } from '../../styling/palette.js';
import { parseColor } from '../../styling/color.js';
import { findRoot } from '../../window/window.js';
import type { Selection } from '../../dom/dom-types.js';
import type { EditEvent } from '../../text-input/index.js';
import { NativeAccessibility } from './native-a11y.js';
import type { NativeTree } from './native-a11y.js';

// Called once by the development prelude, even with several mounted roots. The argument is only there to be part of the
// initialization code: it changes with the startup data that the callback below does not republish, which restarts the program.
export function registerRefresh(_boot: string): void {
  getNativeSession();
  const refresh = installRefresh(previous => new LocalState(previous));
  native.onHotReload(() => {
    const sessions = [...getLiveNativeSessions()].filter(session => !session.disposed);
    if (sessions.length === 0) return;
    refreshAssetRevisions();
    for (const session of sessions) withSurface(session, () => publishTables(session));
    refresh();
  });
}

// Segment style property shared with lapis/src/ui/environment.rs.
const KEYBOARD_AVOIDANCE = 200;
/** Beside the axes of the host's `scrollTo`: the distance the content moved (`SHIFT` in ui/scroll.rs). */
const SHIFT_SCROLL = 4;
const keyframeIds = new Map<string, number>();
/** the field attributes the platform derives keyboard traits from (lapis-edit `ios::Traits::from_attrs`). */
const TRAIT_ATTRS:readonly string[] = ['type', 'inputMode', 'enterKeyHint', 'autoComplete', 'autoCapitalize', 'autoCorrect', 'spellCheck', 'passwordRules'];
export function iconNames(names: string | readonly string[], ids: number[]): void { const list=typeof names==='string'?names.split(' '):names;for (let i=0;i<list.length;i++) getNativeSession().iconIds.set(list[i]!,ids[i]!); }
/** Look up a compile-time registered IconId by icon name (used by lapis-compiler t2-macro expansion of iconOf). */
export function iconIdOf(name: string): number {
  const key = name.startsWith('lucide:') ? name.slice(7) : name;
  const id = getNativeSession().iconIds.get(key);
  if (id === undefined) throw new Error('lapis: iconOf("' + name + '") was not registered by finalize');
  return id;
}
/** Register compile-time keyframe names → IDs (used by lapis-compiler t2-macro finalize prelude). */
export function keyframeNames(names: string | readonly string[], ids: number[]): void {
  const list = typeof names === 'string' ? names.split(' ') : names;
  for (let i = 0; i < list.length; i++) keyframeIds.set(list[i]!, ids[i]!);
}
/** Look up a compile-time registered keyframe ID by name (used by lapis-compiler t2-macro expansion of keyframes). */
export function keyframeIdOf(name: string): number {
  const id = keyframeIds.get(name);
  if (id === undefined) throw new Error('lapis: keyframes "' + name + '" was not registered by finalize');
  return id;
}
class Rect implements DOMRect {
  constructor(readonly x:number,readonly y:number,readonly width:number,readonly height:number) {}
  get top():number{return this.y;} get left():number{return this.x;}
  get right():number{return this.x+this.width;} get bottom():number{return this.y+this.height;}
  toJSON():unknown{return {x:this.x,y:this.y,width:this.width,height:this.height,top:this.top,left:this.left,right:this.right,bottom:this.bottom};}
}
export class NativeElement implements Element {
  /** VirtualList / RecycleList install these on their container element (lists.ts); plain elements keep the no-ops. */
  scrollToIndex:(index:number,options?:{align?:ListAlign})=>void=()=>{};
  scrollToKey:(key:unknown,options?:{align?:ListAlign})=>void=()=>{};
  // Reads come from the T1 mirror (they can trail the screen by one round trip); writes go out as rewrites / SetSel.
  get value():string{return this.host.inputValue(this.node);}
  set value(value:string){this.host.setInputValue(this.node,value);}
  get defaultValue():string{return this.host.editField(this.node)?.defaultValue??'';}
  set defaultValue(value:string){this.host.setAttribute(this.node,'defaultValue',value);}
  get selectionStart():number|null{const e=this.host.editField(this.node);return e?e.mirror.selectionStart:null;}
  set selectionStart(v:number|null){const e=this.host.editField(this.node);if(e)this.host.select(e,v??0,Math.max(v??0,e.mirror.selectionEnd));}
  get selectionEnd():number|null{const e=this.host.editField(this.node);return e?e.mirror.selectionEnd:null;}
  set selectionEnd(v:number|null){const e=this.host.editField(this.node);if(e)this.host.select(e,Math.min(e.mirror.selectionStart,v??0),v??0);}
  get selectionDirection():'forward'|'backward'|'none'|null{return this.host.editField(this.node)?.mirror.selectionDirection??null;}
  setSelectionRange(start:number,end:number,direction?:'forward'|'backward'|'none'):void{const e=this.host.editField(this.node);if(!e)return;const s=Math.min(start,end);if(direction==='backward')this.host.select(e,end,s);else this.host.select(e,s,end);}
  select():void{const e=this.host.editField(this.node);if(e)this.host.select(e,0,e.mirror.text.length);}
  setRangeText(text:string,start?:number,end?:number,mode?:'select'|'start'|'end'|'preserve'):void{const e=this.host.editField(this.node);if(e)this.host.setRangeText(e,text,start??e.mirror.selectionStart,end??e.mirror.selectionEnd,mode??'preserve');}
  constructor(readonly host:NativeHost,readonly node:number){}
  /** DOM `focus({ preventScroll, focusVisible })`: scrolls into view unless preventScroll; focusVisible defaults to the last-input heuristic. */
  focus(options?:{preventScroll?:boolean;focusVisible?:boolean}):void {if(!this.host.exiting.has(this.node))I.focus(this.node,options?.focusVisible,options?.preventScroll);}
  blur():void {I.blur(this.node);}
  getBoundingClientRect():DOMRect{return this.host.measure(this.node);}
  /** One rect per line for an inline span (as the DOM's); a single rect for any other element. */
  getClientRects():DOMRect[]{return this.host.clientRects(this.node);}
  get scrollTop():number{return S.scrollTop(this.node);}get scrollLeft():number{return S.scrollLeft(this.node);}
  scrollTo(x?:number|{left?:number;top?:number;behavior?:'auto'|'instant'|'smooth'},y?:number):void {S.scrollTo(this.node,typeof x==='number'?{left:x,top:y??0}:x??{});}
  scrollIntoView(options?:boolean|{behavior?:'auto'|'instant'|'smooth';block?:'start'|'center'|'end'|'nearest';inline?:'start'|'center'|'end'|'nearest'}):void {S.scrollIntoView(this.node,typeof options==='boolean'?{block:options?'start':'end'}:options);}
  setPointerCapture(id:number):void{I.setPointerCapture(this.node,id);}
  releasePointerCapture(id:number):void{I.releasePointerCapture(this.node,id);}
  hasPointerCapture(id:number):boolean{return I.hasPointerCapture(this.node,id);}
  addEventListener(type:string,listener:(event:Event)=>void):void{this.host.listen(this.node,type as UiEventName,listener);}
  removeEventListener(type:string,listener:(event:Event)=>void):void{this.host.unlisten(this.node,type as UiEventName,listener);}
  contains(other:Element|null):boolean{return other instanceof NativeElement&&other.host===this.host&&D.isValid(other.node)&&I.isInside(other.node,this.node);}
}
/** Splits a class string into its plain utilities and its `placeholder:<utility>` ones (the prefix removed). */
function splitPlaceholderClass(edit:FieldElement,value:string):void{
  const base:string[]=[],ph:string[]=[];
  for(const tok of value.split(/\s+/)){if(tok==='')continue;if(tok.startsWith('placeholder:'))ph.push(tok.slice(12));else base.push(tok);}
  edit.baseClass=base.join(' ');edit.placeholderClass=ph.join(' ');
}
/** One <Input> / <TextArea>: field → wrapper (relative, holds the decorations) → [selection rects, text, caret, composition underline]. */
export class FieldElement {
  palette: import('../../window/window.js').ThemeData['colors'] = defaultTheme.colors;
  mirror: TextInputMirror;
  controlled:string|null=null; defaultValue=''; touched=false;
  disabled=false; readOnly=false; maxLength:number|undefined; filter: readonly import('../../text-input/filters.js').InputFilter[] = []; placeholder=''; type='text'; committed=''; shown=''; masked=false;
  /** The class string without its `placeholder:` utilities, and those utilities: the field wears both while the placeholder is shown. */
  baseClass=''; placeholderClass=''; placeholderShown=false;
  applying=false;
  touchAnchor=0;
  touchWord: readonly [number, number] = [0, 0];
  get session():TextInputMirror|null{return this.mirror.sid ? this.mirror : null;}
  readonly client: EditSessionClient;
  constructor(readonly node:number,readonly text:number,readonly multiline:boolean,readonly unregister:()=>void){
    this.client = new EditSessionClient(node, OpenKind.Field);
    this.mirror = new TextInputMirror(0, "", 0, 0, -1, -1, 0, this.client);
    this.client.channel.edit(K.Attach, node, +multiline, 0, text);
  }
  get password():boolean{return this.type==='password';}

}
// Selection highlight (active / inactive, macOS convention) and caret colors; theme tokens caret / selection come with Q12 (E1).
/** Selection / caret colours (0xRRGGBBAA): theme defaults until the field has caret-* / selection tokens. */
const SELECTION=0x3478f659,SELECTION_INACTIVE=0x8080804d,CARET_LIGHT=0x000000ff,CARET_DARK=0xffffffff;
/** The Rust UiTree kind of each element kind (input / textarea are Rust field kinds 7 / 8; every SVG shape is kind 12). */
const RUST_KIND:Record<ElementKind,number>={view:1,scroll:1,text:2,link:2,icon:5,image:6,input:7,textarea:8,path:10,svg:11,
  'svg:path':12,'svg:circle':12,'svg:ellipse':12,'svg:rect':12,'svg:line':12,'svg:polyline':12,'svg:polygon':12,'svg:g':12};
export class NativeHost extends MountHost<number> implements NativeTree {
  readonly exiting=new Set<number>();
  consumePointer(id: number): void { I.inputState().dismissed.swallow(id); }
  override claimLongPress(): void { this.session.selection?.touch?.claimLongPress(); }
  override afterInput(fn: () => void): void { this.session.afterInput(() => { if (this.context) this.context.event(fn); else fn(); }); }
  private readonly session=getNativeSession();
  override get supportsHaptic(): boolean { return (this.session.compositor.uxCapabilities() & 1) !== 0; }
  override get supportsMenuBar(): boolean { return (this.session.compositor.uxCapabilities() & 2) !== 0; }
  override haptic(kind: HapticKind): void {
    const code = hapticKinds.indexOf(kind);
    if (code >= 0 && this.supportsHaptic) this.session.compositor.haptic(code);
  }
  override setMenuBar(items: readonly NativeMenuItem[], onSelect: (id: string) => void): () => void {
    if (!this.supportsMenuBar) return () => {};
    const root = this.context, owner = currentOwner();
    return this.session.menus.setBar(items, id => {
      guard(() => { if (root) root.event(() => onSelect(id)); else onSelect(id); }, owner);
    }, (rows, strings) => this.session.compositor.setMenuBar(rows, strings));
  }
  override popupMenu(items: readonly import('./native-menu.js').NativeMenuItem[], at: import('./native-menu.js').MenuAnchor): Promise<string | null> | undefined {
    return this.session.menus.open(items, at, (rows, strings, x, y) => this.session.compositor.popupMenu(rows, strings, x, y));
  }
  /** Per node, its style written property by property (a write re-resolves that property only). */
  private readonly styles=new Map<number,NodeStyle>();
  private readonly focusWatchers=new Set<()=>void>();
  private readonly editors=new Map<number,FieldElement>();
  private readonly stopFocus:()=>void;
  private readonly stopEdit:()=>void;
  private readonly bySid=new Map<number,FieldElement>();
  /** The real platform (macOS window) owns text input — keys, IME and the clipboard reach T0 through NSTextInputClient, not editKey. */
  private realPlatform=false;
  protected override publishBack(enabled:boolean,horizontal:boolean):void {
    if (this.session.back === this.back && !this.session.disposed) this.session.compositor.bindBack(enabled,horizontal);
  }
  protected override cancelComposition():void {
    // editDiscard is virtual-only. The command path also hands off to
    // Main, runs platform discard effects and brackets UIKit notifications.
    const s = this.editors.get(I.activeElement())?.session;
    if (s?.composing) {
      this.session.segments.edit(K.Key,s.sid,1,0,0,0,0,0,'Escape');
      this.pump();
    }
  }
  private previousFocus=0;
  private readonly resize:ResizeHub;
  private readonly observer:HostResizeObserver;
  // rootNode hoists a single child into the window. During refresh the
  // old child is gone before refs on its replacement run. Observe the
  // stable mount container for the lifetime of this host.
  private readonly layoutRoot: number;
  private pendingRestore: (() => void)[] = [];
  private parking=0;
  /** A1: elements created as <Scroll> (a Rust View with overflow), semantic hints (VirtualList rows), and the accessibility. */
  private readonly scrollNodes=new Set<number>();
  private readonly hints=new Map<number,Map<string,string>>();
  private readonly stopWindowKeys:()=>void;
  readonly a11y:NativeAccessibility;
  constructor(public root:number, private readonly attachedWindow?: Window){
    super();
    this.layoutRoot = root;
    this.a11y=new NativeAccessibility(this,{now:():number=>this.now(),timer:(fn:()=>void,ms:number):number=>this.timer(fn,ms),cancelTimer:(id:number):void=>this.cancelTimer(id)});
    ensureStyleTable(nativeStyleTable.names,nativeStyleTable.spec,nativeStyleTable.enumNames,nativeStyleTable.enumCodes);
    this.observer = new HostResizeObserver(() => {
      if (this.pendingRestore.length) this.observer.unobserve(this.layoutRoot);
      this.resize.flush();
      if (!this.pendingRestore.length) return;
      const restore = this.pendingRestore;
      this.pendingRestore = [];
      for (const fn of restore) fn();
    });
    // A newly observed element (e.g. a recycled <RecycleList> row whose host border-box size is unchanged)
    // still needs an initial ResizeObserver delivery on the next layout pass.
    this.resize = new ResizeHub(
      element => this.observer.observe((element as NativeElement).node, { box: 'border-box' }),
      element => this.observer.unobserve((element as NativeElement).node),
    );
    this.session.back=this.back;
    this.previousFocus=I.activeElement();
    this.stopFocus=I.watchFocus(()=>{
      const focused=I.activeElement(),previous=this.previousFocus;this.previousFocus=focused;
      if(previous!==focused&&(this.session.elementsBySlot[slotOf(previous)] !== undefined))I.cancelPointerCapture(previous);
      if(previous!==focused){const left=this.editors.get(previous);if(left)this.closeSession(left);}
      const edit=this.editors.get(focused);if(edit&&previous!==focused&&!edit.disabled)this.openSession(edit);
      this.back.composition(edit?.session?.composing === true);
      this.back.refresh();
      for(const callback of [...this.focusWatchers])callback();
    });
    this.stopEdit=I.registerEditHost({frame:(time:number):void=>{this.session.segments.queueEdit(K.Tick,time);this.pump();if(this.realPlatform)this.platformNotes();},prepare:():void=>this.prepareFields()});
    this.session.windowHosts.push(this);
    this.stopWindowKeys=this.session.keys.watch(()=>this.keyListenersChanged());
  }
  private stopWindow:(()=>void)|undefined;
  createWindow(options:RenderOptions):WindowState {
    ensureWindowRegistered();
    // Metrics come from run() / setViewport / DeviceScale; without run() the options (or defaults) stand.
    const rootEl=()=>this.element(I.inputState().root||this.root), topEl=()=>this.element(this.layers().top);
    const state=this.attachedWindow ? windowStateOf(this.attachedWindow) : new WindowState(options,rootEl,topEl);
    if(this.attachedWindow)state.bindSurface(rootEl,topEl);
    const sync=():void=>{
      const st=I.inputState();
      if(st.width>0)state.update({...st.environment,innerWidth:st.width,innerHeight:st.height,devicePixelRatio:st.scale});
    };
    sync();this.stopWindow=I.watchWindowMetrics(sync);
    state.selection=():Selection|null=>this.domSelection();
    return state;
  }
  connected(node:number):boolean {
    if(D.kindOf(node)===D.MARKER)return false;
    // run() mounts Portal roots beside the app subtree. A detached layer
    // must still fail measurement, just like any other unmounted element.
    const st=I.inputState();
    for(let n=node;n&&D.isValid(n);n=D.parentOf(n)){
      if(n===this.root)return true;
      if((n===st.layer||n===st.upper)&&st.root!==0&&D.parentOf(n)===st.root)return true;
    }
    return false;
  }
  createElement(kind:ElementKind):number {
    // Input / textarea are Rust field kinds (7 / 8): field-sizing-content measures the field text set below.
    const shape=kind.startsWith('svg:');
    const node=D.createElement(RUST_KIND[kind]);
    const element=this.element(node);
    // <Svg> shapes take no part in flex (absolute; the Rust UI thread places them from their geometry after layout)
    if(shape){registerShape(node,kind.substring(4));this.setStyleValue(node,'position','absolute');}
    // A Link is a Text with link semantics — role link, in the Tab order, the pointer cursor (Rust's link flag)
    if(kind==='link'){D.setAttribute(node,'data-lapis','link');D.setAttribute(node,'role','link');D.setAttribute(node,'tabindex','0');getNativeHost().setLink(node,true);}
    if(kind==='scroll'){this.scrollNodes.add(node);this.setStyleValue(node,'overflow','auto');}
    if(kind==='image')registerImages();
    if(kind==='input'||kind==='textarea'){
      D.setAttribute(node,'tabindex','0');
      // The wrapper is the containing block of the caret / selection / underline nodes (positioned, full content width).
      const wrapper=D.createElement(1),text=this.createText('');
      this.setStyleValue(wrapper,'position','relative');this.setStyleValue(wrapper,'width','100%');
      // <Input> is one line (E1): the text never wraps; it scrolls horizontally inside the field instead
      if(kind==='input'){this.setStyleValue(wrapper,'whiteSpace','pre');this.setStyleValue(node,'overflowX','clip');}
      // <TextArea> that may not grow any more scrolls its lines; the caret is kept in view after each layout (edit.rs)
      else this.setStyleValue(node,'overflow','auto');
      D.insert(wrapper,text,0);D.insert(node,wrapper,0);
      const multiline=kind==='textarea';
      const edit:FieldElement=new FieldElement(node,text,multiline,I.registerTextField(node,{
        key:(key:string,mods:number,code:string):boolean=>this.fieldKey(node,key,mods,code),
        platformKey:(key:string,mods:number):void=>this.fieldPlatformKey(node,key,mods),
        composing:():boolean=>this.editors.get(node)?.session?.composing===true,
        touch:this.fieldTouch(()=>edit),
        pointer:(k:number,x:number,y:number,detail:number,mods:number):boolean=>{
          if(edit.disabled||!edit.session)return false;
          const handled=edit.client.pointer(k,x,y,detail,(mods&1)!==0,edit.session.rev);
          if(handled)this.pump();
          return handled;
        },
        ime:(op:number,text:string,a:number,b:number,c:number,d:number):void=>{if(edit.session){edit.client.ime(op,text,a,b,c,d);this.pump();}},
      }));
      this.editors.set(node,edit);this.configure(edit);this.syncDisplay(edit);
    }
    if (findRoot()) {
      let previous:number[]=[];
      bindingEffect(() => {
        const data=lexicalTheme(), rows=this.paletteRows(data);
        const edit=this.editors.get(node);
        if(edit)edit.palette=data.colors;
        if(rows.length===previous.length && rows.every((v,i)=>v===previous[i]))return;
        this.session.segments.palette(node,rows);
        previous=rows;
      });
    }
    this.resize.register(element,()=>this.connected(node)&&!this.exiting.has(node),()=>this.measure(node));
    return node;
  }
  createText(text:string):number{return D.createText(text);}
  override createMarker():number { return D.createElement(D.MARKER); }
  insert(parent:number,child:number,before:number|null):void {
    if(child===before)return;
    const tree=this.session.handleHost;
    if(tree.kind(parent)===D.MARKER)throw new TypeError('A structural marker cannot contain children');
    if(before===null&&this.hasLayers()&&parent===I.inputState().root)before=I.topLayer();
    if(before!==null&&(!tree.valid(before)||D.parentOf(before)!==parent))throw new Error('Insertion anchor is not a child of the parent');
    const previous=D.parentOf(child);
    if(previous!==parent||getNativeHost().nextSibling(child)!==(before??0))D.insert(parent,child,before??0);
    if(this.a11y.semantics&&D.kindOf(child)!==D.MARKER)this.a11y.semantics.inserted(parent,child,previous||null);
  }
  private forget(node:number):void {
    const edit=this.editors.get(node);
    if(edit){edit.unregister();if(edit.session!==null)this.bySid.delete(edit.session.sid);this.session.segments.edit(K.Detach,node);this.editors.delete(node);}
    if(node>0)this.observer.unobserve(node);
    this.session.settleExit(node);this.through.delete(node);
    forgetPath(node);this.styles.delete(node);this.exiting.delete(node);
    this.scrollNodes.delete(node);this.hints.delete(node);
  }
  remove(node:number):void {
    if(this.a11y.semantics&&D.isValid(node)&&D.kindOf(node)!==D.MARKER)this.a11y.semantics.removing(node);
    if(node>0){
      if(this.hasFocus(node))I.blur(I.activeElement());
      I.cancelCapturesInside(node);
    }
    if(D.isValid(node))D.remove(node,child=>this.forget(child));
  }
  override removeBatch(nodes:readonly number[]):void { for (const node of nodes) this.remove(node); }
  detach(node:number):void{
    if(this.a11y.semantics&&D.isValid(node)&&D.kindOf(node)!==D.MARKER)this.a11y.semantics.removing(node);
    if(this.hasFocus(node))I.blur(I.activeElement());
    I.cancelCapturesInside(node);
    if(!this.parking)this.parking=D.createElement(1);D.insert(this.parking,node,0);
  }
  children(node:number):number[]{
    const tree=getNativeHost(),out:number[]=[];
    for(let child=tree.firstChild(node);child;child=tree.nextSibling(child))out.push(child);
    return out;
  }
  next(node:number):number|null{return D.isValid(node)?getNativeHost().nextSibling(node)||null:null;}
  setText(node:number,text:string):void{D.setText(node,text);this.a11y.semantics?.textChanged(node);}
  private readonly through = new Set<number>();
  setHitThrough(node:number,through:boolean):void{
    if (through) this.through.add(node); else this.through.delete(node);
    if(!this.exiting.has(node))getNativeHost().setHitMode(node,through?1:0);}
  /** Bind a compositor channel of the node to a value (vid 0 unbinds); sent after this frame's scene so the Create comes first. */
  override bindValue(node:number,prop:number,vid:number):boolean{const k=D.kindOf(node);if(k===10||k===12)setPathBound(node,prop,vid!==0);getNativeHost().valueBindNode(node,prop,vid);return true;}
  override scrollMax(node:number,axis:number):number{return I.scrollMax(node,axis);}
  /** <Scroll scrollX={v}> — two-way on the compositor; also recorded by the scene (scrollTo becomes a value write, Quiet). */
  override bindScroll(node:number,prop:number,vid:number,quiet:boolean):boolean{return getNativeHost().valueBindScroll(node,prop,vid,quiet);}
  /** drag / pinch recognized on the compositor (sent after this frame's scene, like bindValue). */
  override bindGesture(node:number,kind:number,flags:number,vx:number,vy:number,params:number[],snaps:number[]):boolean{return getNativeHost().gestureBind(node,kind,flags,vx,vy,params,snaps);}
  override gestureCtl(node:number,action:number):void{getNativeHost().gestureCtl(node,action,0);}
  setStyleValue(node:number,property:StyleProperty,value:StyleValue):void {
    const known=this.styles.get(node),style=known??new NodeStyle();
    if(!style.set(node,property,value))return;
    if(known===undefined)this.styles.set(node,style);
    if(property==='display'||property==='visibility')this.a11y.semantics?.subtreeChanged(node);
  }
  override setFilters(node: number, rules: readonly import('../../text-input/filters.js').InputFilter[]): void {
    const edit = this.editors.get(node);
    if (edit) {
      edit.filter = rules;
      this.configure(edit);
    }
  }
  override imageSource(node: number, src: import('../../graphics/assets.js').ImageSource | undefined): void {
    this.setAttribute(node, 'src', imageAddress(node, src));
  }
  override setClassStyle(node:number,literal:string,style:number):void{
    // a text field splits its placeholder classes off the text: it keeps the class-string path
    if(this.editors.get(node)!==undefined){this.setAttribute(node,'class',literal);return;}
    D.setClassStyle(node,literal,style);this.a11y.semantics?.subtreeChanged(node);
  }
  setAttribute(node:number,name:string,value:string|null):void { this.setAttrId(node,attrId(name),value); }
  override setAttrId(node:number,id:number,value:string|null):void {
    const edit=this.editors.get(node);
    switch(id){
      // A class can hide the subtree (hidden, invisible): the semantics re-read its visibility
      case ATTR_CLASS:
        if(edit){splitPlaceholderClass(edit,value??'');this.applyFieldClass(edit);}else D.setClass(node,value??'');
        this.a11y.semantics?.subtreeChanged(node);return;
      case ATTR_CLIP_PATH:case ATTR_CLIP_RULE:setClipAttribute(node,id,value);return;
      case ATTR_KEYBOARD_AVOIDANCE:
        if(value!==null&&value!=='dock'&&value!=='scroll')throw new Error('lapis: expected keyboardAvoidance="dock" or "scroll"');
        D.setStyleValue(node,KEYBOARD_AVOIDANCE,M_PX,value==='dock'?1:value==='scroll'?2:0);return;
      case ATTR_NAME:
        if(D.kindOf(node)!==5)break;
        {const key=(value??'').replace('lucide:','');const icon=getNativeSession().iconIds.get(key);if(value!==null&&icon===undefined)throw new Error('Unregistered Lucide icon: '+key);D.setIcon(node,icon??0);}
        return;
      case ATTR_SIZE:
        if(D.kindOf(node)!==5)break;
        {const px=value===null?undefined:Number(value);this.setStyleValue(node,'width',px);this.setStyleValue(node,'height',px);}
        return;
      case ATTR_HORIZONTAL:if(value!==null)this.setStyleValue(node,'flexDirection','row');break;
      case ATTR_DISABLED:
        // A disabled link is aria-disabled and not focusable (the disabled state bit also stops its clicks)
        if(D.getAttribute(node,'data-lapis')==='link')D.setAttribute(node,'aria-disabled',value===null?null:'true');
        else if(edit)edit.disabled=value!==null;
        else break;
        if(value!==null&&this.hasFocus(node))I.blur(node);
        break;
      default:
        if(edit)this.setFieldAttribute(edit,id,value);
        else if(id>=FIXED_ATTRS){
          // <Path> / <Svg> / shape geometry and paint attributes go to the Rust path table
          const vk=D.kindOf(node);
          if((vk===10||vk===11||vk===12)&&setPathAttribute(node,attrName(id),value))return;
        }
    }
    if(id===ATTR_TAB_INDEX)D.setAttribute(node,'tabindex',value===null&&edit?'0':value);
    else D.setAttributeId(node,id,value);
    this.a11y.semantics?.attributeChanged(node,attrName(id));
    // keyboard traits (type, inputMode, enterKeyHint, autoComplete, …) of a field with a session reach the platform view now
    if(edit&&edit.session!==null&&TRAIT_ATTRS.includes(attrName(id)))this.sendTraits(node);
  }
  private setFieldAttribute(edit:FieldElement,id:number,value:string|null):void {
    switch(id){
      // `value` makes the field controlled (reconciled after every batch); `defaultValue` is the uncontrolled initial value.
      case ATTR_VALUE:edit.controlled=value;if(value!==null)this.write(edit,value);break;
      case ATTR_DEFAULT_VALUE:edit.defaultValue=value??'';if(edit.controlled===null&&!edit.touched)this.write(edit,edit.defaultValue);break;
      case ATTR_READ_ONLY:edit.readOnly=value!==null;this.configure(edit);break;
      case ATTR_MAX_LENGTH:{const length=value===null?NaN:Number(value);edit.maxLength=Number.isInteger(length)&&length>=0?length:undefined;this.configure(edit);break;}
      case ATTR_PLACEHOLDER:edit.placeholder=value??'';this.syncDisplay(edit);break;
      case ATTR_TYPE:edit.type=value??'text';this.configure(edit);this.syncDisplay(edit);break;
    }
  }
  inputValue(node:number):string{return this.editors.get(node)?.mirror.text??'';}
  editField(node:number):FieldElement|undefined{return this.editors.get(node);}
  /** Rules for the EditCore: the `filter` attribute, `maxLength`, single line for <Input>, `type="number"` → charset decimal. */
  private configure(edit:FieldElement):void{
    this.session.segments.configure(edit.node,edit.multiline,edit.password,edit.readOnly,
      edit.type==='number',edit.filter,edit.maxLength);
  }
  /** The field's class: the base utilities, plus its `placeholder:` utilities (later wins, as in a class literal) while the placeholder is shown. */
  private applyFieldClass(edit:FieldElement):void{
    D.setClass(edit.node,edit.placeholderShown&&edit.placeholderClass!==''?edit.baseClass+' '+edit.placeholderClass:edit.baseClass);
  }
  private syncDisplay(edit:FieldElement):void {
    const value=edit.mirror.text,placeholder=value===''&&edit.placeholder!=='';
    if(placeholder!==edit.placeholderShown){edit.placeholderShown=placeholder;if(edit.placeholderClass!=='')this.applyFieldClass(edit);}
    const shown=placeholder?edit.placeholder:value, masked=edit.password&&!placeholder;
    if(shown===edit.shown&&masked===edit.masked)return;
    edit.shown=shown;edit.masked=masked;
    this.session.segments.queueEdit(K.Display,edit.node,+masked,0,0,0,0,0,"",shown);
    this.a11y.semantics?.textChanged(edit.text);
    this.a11y.semantics?.attributeChanged(edit.node,'value');
  }
  /** element.value = v (uncontrolled) or a new controlled `value`. */
  setInputValue(node:number,value:string):void {
    const edit=this.editors.get(node);if(!edit)return;
    if(edit.controlled!==null)edit.controlled=value;
    this.write(edit,value);
  }
  /** A value the app writes is not the user's: the next `change` is measured from it. A rewrite from inside the field's own input handler keeps the pending one. */
  private write(edit:FieldElement,value:string):void{
    const before=edit.mirror.text;
    this.program(edit,value);
    if(!edit.applying&&edit.mirror.text!==before)edit.committed=edit.mirror.text;
  }
  /** A programmatic value: without a session the EditCore is set directly (no events, undo cleared); with one it goes out as a rewrite. */
  private program(edit:FieldElement,value:string):void{
    const s=edit.session;
    if(s===null){
      if(this.session.segments.edit(K.Value,edit.node,0,0,0,0,0,0,"",value).values[0]){edit.mirror.text=value;edit.mirror.anchor=edit.mirror.focus=value.length;}
      this.syncDisplay(edit);
      return;
    }
    if(edit.controlled===null)s.requested=value;
    if(!edit.applying)this.reconcile(edit);
  }
  private reconcile(edit:FieldElement):void{
    const s=edit.session;if(s===null)return;
    if(s.requested!==null&&s.requested===s.text)s.requested=null;
    const desired=edit.controlled??s.requested;
    if(desired!==null&&s.reconcile(desired))this.pump();
  }
  select(edit:FieldElement,anchor:number,focus:number,origin=ORIGIN_PROGRAM):void{
    const s=edit.session;
    if(s===null){
      // Without a session the selection lives in the T1 EditCore (kept across sessions, like undo)
      const st=this.session.segments.edit(K.Select,edit.node,2,0,anchor,focus).values;edit.mirror.anchor=st[0]??0;edit.mirror.focus=st[1]??0;
      return;
    }
    s.setSelection(anchor,focus,origin);this.pump();
  }
  setRangeText(edit:FieldElement,text:string,start:number,end:number,mode:'select'|'start'|'end'|'preserve'):void{
    const cur=edit.mirror.text,s0=Math.max(0,Math.min(cur.length,start)),e0=Math.max(s0,Math.min(cur.length,end));
    const next=cur.substring(0,s0)+text+cur.substring(e0);
    if(edit.controlled!==null)edit.controlled=next;
    this.write(edit,next);
    if(mode==='select')this.select(edit,s0,s0+text.length);
    else if(mode==='start')this.select(edit,s0,s0);
    else if(mode==='end')this.select(edit,s0+text.length,s0+text.length);
  }
  /**
   * the attributes the platform derives the keyboard traits from, plus the autofill group — the nearest ancestor with
   * `role="form"` (what a `<form>` is on the Web; the `<Form>` element is not built yet).
   */
  private sendTraits(node:number):void{
    const parts:string[]=[];
    for(const name of TRAIT_ATTRS){const v=D.getAttribute(node,name);if(v!==null)parts.push(name,v);}
    for(let n=D.isValid(node)?D.parentOf(node):0;n&&D.isValid(n);n=D.parentOf(n))if(D.getAttribute(n,'role')==='form'){parts.push('autofillGroup','form-'+String(n));break;}
    this.session.segments.traits(node,parts);
  }
  private mirror(edit: FieldElement, sid: number): TextInputMirror {
    const {values, text} = this.session.segments.edit(K.Snapshot, edit.node);
    return new TextInputMirror(sid, text, values[1]!, values[2]!, values[3]!, values[4]!, values[0]!, edit.client);
  }
  private openSession(edit:FieldElement):void{
    if(edit.session!==null)return;
    // every connected field's traits and group are known before a session opens (a focused group member opens resident
    // sessions for the others, so the system's password autofill sees the whole form)
    for(const other of this.editors.values())if(this.connected(other.node))this.sendTraits(other.node);
    const sid=edit.client.open();if(sid===0)return;
    edit.mirror = this.mirror(edit, sid);
    this.bySid.set(sid,edit);edit.committed=edit.mirror.text;
    // One selection per window — focusing a field clears the static text selection
    getSelection().removeAllRanges();
    if(!this.realPlatform&&this.session.segments.edit(K.Platform).values[0]){this.realPlatform=true;I.setKeyReply((token:number,handled:boolean):void=>{this.session.segments.edit(K.Reply,token,+handled);});}
    if(this.realPlatform)this.session.segments.edit(K.Listeners,0,+this.keyListenersOnPath(edit.node));
  }
  private closeSession(edit:FieldElement):void{
    const s=edit.session;if(s===null)return;
    edit.client.close();this.pump();
    this.bySid.delete(s.sid);
    edit.mirror = this.mirror(edit, 0);
    if(this.realPlatform)this.session.segments.edit(K.Listeners);
    this.syncDisplay(edit);this.commitInput(edit.node);
  }
  /** Delivers T0's delta batches: mirror update and DOM events, then ack and controlled-value reconciliation. */
  private pump():void{
    for(let guard=0;guard<100000;guard++){
      const b=this.session.segments.pollEdit();if(!b)return;const edit=this.bySid.get(b.sid);const s=edit?.session;
      if(edit===undefined||s===undefined||s===null)continue;
      edit.applying=true;let ok=true;
      try{ok=s.applyBatch(b,(e:EditEvent):void=>this.dispatchEdit(edit,e));}
      finally{edit.applying=false;}
      if(!ok){
        // A dropped batch is a defect (dev assertion in the design); resynchronise the mirror from T0's snapshot
        edit.mirror = this.mirror(edit, s.sid);
      }
      if(!this.bySid.has(b.sid)||edit.session===null)continue;
      if (edit.node===I.activeElement()) this.back.composition(edit.session.composing);
      this.syncDisplay(edit);edit.session.ack();this.reconcile(edit);
    }
  }
  /**
   * E2 (iOS): what T0 reports outside the delta batches — the system took the focus away (keyboard dismiss button, a call: TS
   * decides to blur), and the system filled a resident field of an autofill group (no active session, so the value is re-read and
   * input / change are dispatched like a browser's autofill).
   */
  private platformNotes():void{
    for(const node of this.session.segments.edit(K.Resigned).values)if(this.hasFocus(node))I.blur(node);
    for(const node of this.session.segments.edit(K.Changed).values){
      const edit=this.editors.get(node);if(!edit||edit.session!==null)continue;
      const before=edit.mirror.text;
      edit.mirror = this.mirror(edit, 0);
      edit.touched=true;this.syncDisplay(edit);
      I.emit(node,'input',{data:null,inputType:'insertReplacementText',isComposing:false,start:0,end:edit.mirror.text.length});
      this.commitRewrite(node,before);
    }
  }
  private dispatchEdit(edit:FieldElement,e:EditEvent):void{
    if(e.type==='input'||e.type==='beforeinput')edit.touched=true;
    I.emit(edit.node,e.type as UiEventName,{data:e.data,inputType:e.inputType,isComposing:e.isComposing,start:e.start,end:e.end},false);
  }
  /** The OS trackpad pinch as WebKit GestureEvents at `node`, bubbling to the gesture hubs (gestures.ts). */
  emitGesture(node:number,kind:'gesturestart'|'gesturechange'|'gestureend',init:GestureInit):void{I.emit(node,kind,init);}
  invoke(node:number,run:()=>void):void {
    if(this.context?.owner?.disposed || this.exiting.has(node))return;
    if(this.context)this.context.event(run);else run();
  }
  private commitInput(node:number):void {const edit=this.editors.get(node);if(edit&&edit.mirror.text!==edit.committed){edit.committed=edit.mirror.text;I.emit(node,'change');}}
  /** The end of a user rewrite of a field without a session (a screen reader, autofill), once the app's bindings have answered its
   *  `input`: a controlled field whose app did not take the value goes back to its own; `change` if it differs from before. */
  private commitRewrite(node:number,before:string):void {
    batch(()=>dispatch(()=>{
      const edit=this.editors.get(node);if(!edit)return;
      if(edit.controlled!==null&&edit.session===null&&edit.mirror.text!==edit.controlled)this.program(edit,edit.controlled);
      if(edit.mirror.text!==before){edit.committed=edit.mirror.text;I.emit(node,'change');}
    }));
  }
  /** keydown default action on a focused field: the virtual platform's key bindings run the EditCore command. */
  private fieldKey(node:number,key:string,mods:number,code:string):boolean{
    const edit=this.editors.get(node);if(!edit||edit.disabled||this.exiting.has(node))return false;
    const s=edit.session;if(s===null)return false;
    if(this.realPlatform){
      // The platform's text input already ran every editing command it wanted; what reaches here is what it handed back:
      // the single-line Enter commits (change, form submit), the rest (Tab, Esc, app shortcuts) takes the ordinary defaults.
      if(key==='Enter'&&!edit.multiline&&(mods&15)===0){this.commitInput(node);return true;}
      return false;
    }
    const handled=edit.client.key(key,mods,code);
    this.pump();
    if(handled&&(mods&10)!==0){
      // Copy / cut / paste on a field notify after the operation (not cancelable)
      const k=key.toLowerCase();
      if(k==='c')I.emit(node,'copy');else if(k==='x')I.emit(node,'cut');else if(k==='v')I.emit(node,'paste');
    }
    if(!handled&&key==='Enter'&&!edit.multiline){this.commitInput(node);return true;}
    return handled;
  }
  /** A key the real platform's text input handled (E1): copy / cut / paste on a field notify after the operation. */
  private fieldPlatformKey(node:number,key:string,mods:number):void{
    if((mods&10)===0)return;
    const k=key.toLowerCase();
    if(k==='c')I.emit(node,'copy');else if(k==='x')I.emit(node,'cut');else if(k==='v')I.emit(node,'paste');
  }
  private fieldTouch(get:()=>FieldElement):I.TouchField{
    return {
      state:():I.TouchFieldState|undefined=>{
        const edit=get(),s=edit.session;
        if(edit.disabled||!s||s.composing||!D.isValid(edit.text))return undefined;
        const text=s.text,len=text.length,collapsed=s.anchor===s.focus;
        const all=len===0||(s.selectionStart===0&&s.selectionEnd>=len);
        const wrapper=D.parentOf(edit.text),origin=O.screenOrigin(wrapper);
        const map=(off:number):number=>edit.masked?[...text.slice(0,off)].length:off;
        let start:I.TouchFieldCaret,end:I.TouchFieldCaret;
        if(!collapsed){
          const rects=getNativeHost().textSelectionRects(edit.text,map(s.selectionStart),map(s.selectionEnd));
          if(rects.length<4)return undefined;
          const i=rects.length-4;
          start={x:origin[0]!+rects[0]!,y:origin[1]!+rects[1]!,height:rects[3]!};
          end={x:origin[0]!+rects[i]!+rects[i+2]!,y:origin[1]!+rects[i+1]!,height:rects[i+3]!};
        }else{
          const a=map(s.selectionStart),shownLen=edit.masked?[...edit.shown].length:edit.shown.length;
          const at=a<shownLen?a:a-1;
          const rects=shownLen>0?getNativeHost().textSelectionRects(edit.text,at,at+1):[];
          const caret=rects.length>=4
            ?{x:origin[0]!+rects[0]!+(a<shownLen?0:rects[2]!),y:origin[1]!+rects[1]!,height:rects[3]!}
            :{x:origin[0]!,y:origin[1]!,height:D.nodeH(wrapper)||Math.max(16,D.nodeH(edit.node)-8)};
          start=end=caret;
        }
        return {key:edit.node+':'+s.selectionStart+':'+s.selectionEnd,collapsed,readOnly:edit.readOnly,password:edit.password,all,start,end,startNode:edit.text,endNode:edit.text};
      },
      beginWord:():void=>{const edit=get(),s=edit.session;if(s)edit.touchWord=[s.selectionStart,s.selectionEnd];},
      beginHandle:(part:'start'|'end'):void=>{
        const edit=get(),s=edit.session;if(!s)return;
        const a=s.selectionStart,b=s.selectionEnd;
        edit.touchAnchor=part==='start'?b:a;
        this.select(edit,edit.touchAnchor,part==='start'?a:b);
      },
      dragTo:(x:number,y:number,word:boolean):void=>{
        const edit=get(),s=edit.session;if(edit.disabled||!s)return;
        if(word){
          if(edit.client.pointer(0,x,y,2,false,s.rev))this.pump();
          const now=edit.session;if(!now)return;
          const [a0,a1]=edit.touchWord,w0=now.selectionStart,w1=now.selectionEnd;
          if(w0<a0)this.select(edit,a1,w0);else this.select(edit,a0,Math.max(a1,w1));
          return;
        }
        const prev=s.focus;
        if(edit.client.pointer(0,x,y,1,true,s.rev)){edit.client.pointer(2,x,y,0,false,s.rev);this.pump();}
        const now=edit.session;
        if(now&&now.anchor===now.focus&&prev!==edit.touchAnchor)this.select(edit,edit.touchAnchor,prev);
      },
      action:(kind:'cut'|'copy'|'paste'|'all'):void=>{
        const edit=get();if(edit.disabled||!edit.session)return;
        edit.client.ime(4,kind==='all'?'selectAll:':kind+':',0,0,-1,-1);
        this.pump();
        if(kind==='cut'||kind==='copy'||kind==='paste')I.emit(edit.node,kind);
      },
    };
  }
  private prepareFields():void {
    if(!this.editors.size)return;
    const width=2/(I.inputState().scale||1),dark=getNativeHost().isDark();
    for(const edit of this.editors.values()){
      if(!this.connected(edit.node))continue;
      const selection=this.themeColor(edit,'selection',dark)??SELECTION;
      const caret=this.themeColor(edit,'caret',dark)??(dark?CARET_DARK:CARET_LIGHT);
      setSelectionColor(selection);
      edit.client.appearance(caret,selection,width,SELECTION_INACTIVE,edit.readOnly);
    }
  }
  // Only lexical overrides cross the wire. Unmodified slots use the compiler's
  // lith.theme.ts values. A portal captures the same owner as its source.
  private readonly palettes = new WeakMap<import('../../window/window.js').ThemeData, number[]>();
  private paletteRows(data:import('../../window/window.js').ThemeData):number[] {
    const cached = this.palettes.get(data);
    if (cached) return cached;
    const rows:number[] = [];
    const names = Object.keys(semanticColors);
    for (let i=0;i<names.length;i++) {
      const name=names[i] as keyof typeof semanticColors, v=data.colors[name];
      if (v === undefined) continue;
      const light=parseColor(typeof v==='string'?v:v.light),dark=parseColor(typeof v==='string'?v:v.dark);
      if (light<0 || dark<0) throw new Error('Invalid palette color '+name);
      rows.push(i,light,dark);
    }
    for (let i=0;i<radiusSlots.length;i++) {
      const name=radiusSlots[i]!, value=data.radius[name];
      if (value!==undefined) rows.push(names.length+i,value,value);
    }
    for (let i=0;i<shadowSlots.length;i++) {
      const name=shadowSlots[i]!, value=data.shadow[name];
      if (!name || !value) continue;
      const target=shadowSlots.findIndex(slot=>slot===value);
      if (target<0) throw new Error('Invalid shadow preset '+value);
      rows.push(names.length+radiusSlots.length+i,target,target);
    }
    this.palettes.set(data,rows);
    return rows;
  }
  private themeColor(edit:FieldElement,token:'caret'|'selection',dark:boolean):number|undefined{
    const v=edit.palette[token] ?? defaultTheme.colors[token];
    if (v===undefined) return undefined;
    const color=parseColor(typeof v==='string'?v:dark?v.dark:v.light);
    return color<0?undefined:color;
  }
  /** `window.getSelection()`: the static selection with element nodes (a text run is reported as its element). */
  private domSelection():Selection{
    const s=getSelection(),host=this;
    const el=(n:number):NativeElement|null=>{if(n===0||!D.isValid(n))return null;const e=D.kindOf(n)===4?D.parentOf(n):n;return e===0?null:host.element(e);};
    const leaf=(e:Element):number=>{const n=host.target(e);if(D.kindOf(n)===4)return n;for(let c=D.firstChildOf(n);c!==0;c=D.nextSiblingOf(c))if(D.kindOf(c)===4)return c;return n;};
    return {
      get anchorNode(){return el(s.anchorNode);},get anchorOffset(){return s.anchorOffset;},
      get focusNode(){return el(s.focusNode);},get focusOffset(){return s.focusOffset;},
      get isCollapsed(){return s.isCollapsed;},get rangeCount(){return s.rangeCount;},
      toString:():string=>selectedText(),removeAllRanges:():void=>s.removeAllRanges(),
      selectAllChildren:(node:Element):void=>s.selectAllChildren(host.target(node)),
      collapse:(node:Element|null,offset=0):void=>{if(node===null)s.removeAllRanges();else s.collapse(leaf(node),offset);},
      extend:(node:Element,offset=0):void=>s.extend(leaf(node),offset),
    };
  }
  /** The focus path has an onKeyDown listener or a window key subscriber is active (keys then make a serial round trip to TS before the IME). */
  private keyListenersOnPath(node:number):boolean{
    if(this.session.keys.size>0)return true;
    for(let n=node;n&&D.isValid(n);n=D.parentOf(n))if((this.session.listenersBySlot[slotOf(n)]?.get('keydown')?.length??0)>0)return true;
    return false;
  }
  private keyListenersChanged():void{
    if(!this.realPlatform)return;
    const f=I.activeElement(),edit=this.editors.get(f);
    if(edit?.session)this.session.segments.edit(K.Listeners,0,+this.keyListenersOnPath(f));
  }
  listen(node:number,kind:UiEventName,handler:(event:Event)=>void):void {
    if(this.session.disposed||!this.session.handleHost.valid(node))return;
    this.element(node);
    let byKind=this.session.listenersBySlot[slotOf(node)];if(!byKind){byKind=new NodeListeners();this.session.listenersBySlot[slotOf(node)]=byKind;}
    const entry=new Listener(kind,handler);
    let list=byKind.get(kind);if(list){list.push(entry);if(kind==='keydown')this.keyListenersChanged();return;}
    const interactive=this.interactive(node);
    list=[entry];byKind.set(kind,list);this.spanChanged(node,interactive);
    if(kind==='keydown')this.keyListenersChanged();
    const code=eventCode(kind);
    if(code<0)return;
    D.traceNode('on',[node,code]);
    byKind.mask |= 1 << code;
    this.session.segments.mask(node,byKind.mask);
  }
  measure(node:number):DOMRect {
    if(!this.connected(node))throw new Error('Cannot measure an unmounted element');
    // an inline span: the union of its per-line rects, as the browser's
    const v=getNativeHost().inlineRects(node);
    if(v.length>0){
      const rects=this.clientRects(node);
      let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
      for(const r of rects){x0=Math.min(x0,r.x);y0=Math.min(y0,r.y);x1=Math.max(x1,r.x+r.width);y1=Math.max(y1,r.y+r.height);}
      return new Rect(x0,y0,x1-x0,y1-y0);
    }
    const origin=O.screenOrigin(node);
    return new Rect(origin[0]!,origin[1]!,D.nodeW(node),D.nodeH(node));
  }
  clientRects(node:number):DOMRect[] {
    if(!this.connected(node))return [];
    const v=getNativeHost().inlineRects(node),origin=O.screenOrigin(node),x=origin[0]!,y=origin[1]!;
    if(v.length===0)return [new Rect(x,y,D.nodeW(node),D.nodeH(node))];
    const out:DOMRect[]=[];
    for(let k=0;k+3<v.length;k+=4)out.push(new Rect(x+v[k]!,y+v[k+1]!,v[k+2]!,v[k+3]!));
    return out;
  }
  element(node:number):NativeElement{
    let element=this.session.elementsBySlot[slotOf(node)];if(!element){element=new NativeElement(this,node);this.session.elementsBySlot[slotOf(node)]=element;}return element;
  }
  target(element:Element):number {if(!(element instanceof NativeElement))throw new TypeError('Expected a native Lapis element');return element.node;}
  layers():{root:number;hierarchy:number;top:number}{
    const created=!this.hasLayers(), top=I.upperLayer(), hierarchy=I.topLayer(), root=I.inputState().root;
    // The lazy layer roots are inserted directly by input.ts, outside insert().
    // Publish their parent edge even when the first portal opens after activation.
    if(created){
      this.a11y.semantics?.inserted(root,hierarchy,null);
      this.a11y.semantics?.inserted(root,top,null);
    }
    return {root,hierarchy,top};
  }
  hasLayers():boolean{const st=I.inputState();return st.upper!==0&&D.isValid(st.upper);}
  createLayer(modal = false):number{
    const node=this.createElement('view');
    this.setStyleValue(node,'position','absolute');for(const side of ['top','right','bottom','left'] as const)this.setStyleValue(node,side,0);
    // Modal gaps must occlude scroll targets even without a painted backdrop.
    this.setHitThrough(node,!modal);return node;
  }
  private readonly inert=new Set<number>();
  private contentInert=false;
  private stopBlocking:(()=>void)|undefined;
  private watchBlocked():void{this.stopBlocking??=I.registerBlocker(n=>this.blocks(n));}
  private blocks(n:number):boolean{
    if(!this.contentInert&&!this.inert.size&&!this.exiting.size)return false;
    const st=I.inputState();
    // Page content can still be detached. Only the layer roots and their descendants escape contentInert.
    let page=this.contentInert&&n!==st.root;
    for(let p=n;p!==0&&D.isValid(p);p=D.parentOf(p)){
      if(this.inert.has(p)||this.exiting.has(p))return true;
      if(p===st.layer||p===st.upper)page=false;
    }
    return page;
  }
  setInert(node:number,inert:boolean):void{
    if(D.kindOf(node)===D.MARKER)return;
    if(inert){
      this.inert.add(node);
      this.watchBlocked();
      const focused=I.activeElement();if(focused&&I.isInside(focused,node))I.blur(focused);
    }else this.inert.delete(node);
    // The semantics read the blocked subtree as hidden (isInert); aria-hidden stays for aria-hidden: style variants.
    if(D.isValid(node))D.setAttribute(node,'aria-hidden',inert?'true':null);
    this.a11y.semantics?.subtreeChanged(node);
  }
  setContentInert(inert:boolean):void{
    this.contentInert=inert;
    if(inert){this.watchBlocked();const focused=I.activeElement();if(focused&&this.blocks(focused))I.blur(focused);}
    const root=I.inputState().root;
    if(D.isValid(root))for(let node=D.firstChildOf(root);node;node=D.nextSiblingOf(node))this.a11y.semantics?.subtreeChanged(node);
  }
  override afterLayout(fn: () => void): void {
    // Request one post-layout delivery even when no component observes sizes.
    if (!this.pendingRestore.length && D.isValid(this.layoutRoot)) this.observer.observe(this.layoutRoot, { box: 'border-box' });
    this.pendingRestore.push(fn);
  }
  override draft(node: number, editor: import('../../dom/dom-types.js').InputElement): string {
    const session = this.editors.get(node)?.session;
    if (!session?.composing) return editor.value;
    return session.text.slice(0, session.markedStart) + session.text.slice(session.markedEnd);
  }
  focused():number|null{const n=I.activeElement();return n===0?null:n;}
  tabOrder(node:number):number[]{return node>0&&D.isValid(node)?I.tabOrder(node):[];}
  focusShown():boolean{return I.inputState().visible;}
  /** Rust anchored positioning (anchor.rs): the compositor places the node against the target every frame, following scrolls. */
  anchor(node:number,target:number|null,placement:AnchorPlacement,onSide:(side:AnchorPlacement['side'])=>void,rect?:()=>Box):()=>void{
    this.setStyleValue(node,'position','absolute');
    const anchors=this.session.anchors;
    const mode=O.placementOf(placement.side+'-'+placement.align)|(placement.flip?16:0)|(placement.shift?32:0)|(placement.fit?256:0);
    const set=(to:number):void=>getNativeHost().setAnchor(node,to,mode,placement.offset,placement.padding);
    if(target!==null)set(target);
    // A rectangle is sent relative to its target, which the compositor follows by itself. The window's root exists from its first layout.
    let within=target;
    const sent=[NaN,NaN,NaN,NaN];
    const aim=rect===undefined?undefined:():void=>{
      if(within===null){const root=I.inputState().root;if(root===0)return;set(within=root);}
      if(!D.isValid(within)||target!==null&&!this.connected(target))return;
      const box=rect(),origin=O.screenOrigin(within),next=[box.x-origin[0]!,box.y-origin[1]!,box.width,box.height];
      if(next.every((v,i)=>Math.abs(v-sent[i]!)<1/64))return;
      for(let i=0;i<4;i++)sent[i]=next[i]!;
      getNativeHost().setAnchorRect(node,next[0]!,next[1]!,next[2]!,next[3]!);
    };
    const owner=currentOwner(),anchor=new NativeAnchor(placement.side,side=>guard(()=>this.invoke(node,()=>onSide(side)),owner),aim,placement.fit===true);
    anchors.set(node,anchor);
    // An exiting overlay keeps its place until it is removed.
    return ()=>{if(anchors.get(node)===anchor)anchors.delete(node);if(D.isValid(node)&&!this.exiting.has(node))getNativeHost().setAnchor(node,0,0,0,0);};
  }
  anchorArrow(node:number,overlay:number):()=>void{
    this.setStyleValue(node,'position','absolute');
    getNativeHost().setAnchorArrow(node,overlay);
    return ()=>{if(D.isValid(node)&&!this.exiting.has(node))getNativeHost().setAnchor(node,0,0,0,0);};
  }
  unlisten(node:number,kind:UiEventName,handler:(event:Event)=>void):void{
    if(this.session.disposed||!this.session.handleHost.valid(node))return;
    const byKind=this.session.listenersBySlot[slotOf(node)],list=byKind?.get(kind);
    if(!list)return;
    Listener.remove(list,kind,handler);
    if(list.length===0){
      const interactive=this.interactive(node);
      byKind!.delete(kind);this.spanChanged(node,interactive);
      const code=eventCode(kind);
      if(code>=0){
        byKind!.mask &= ~(1 << code);
        this.session.segments.mask(node,byKind!.mask);
      }
      if(byKind!.size===0)this.session.listenersBySlot[slotOf(node)]=undefined;
    }
    if(kind==='keydown')this.keyListenersChanged();
  }
  hasFocus(node:number):boolean {for(let n=I.activeElement();n&&D.isValid(n);n=D.parentOf(n))if(n===node)return true;return false;}
  override refocuses(node:number):boolean {return I.inputState().keyboard||I.textField(node)===undefined;}
  watchFocus(callback:()=>void):()=>void {this.focusWatchers.add(callback);return ()=>{this.focusWatchers.delete(callback);};}
  override cancelExit(node:number):void {
    if (D.kindOf(node) === D.MARKER) return;
    this.exiting.delete(node);
    this.session.settleExit(node);
    if (D.kindOf(node) !== 4) this.session.segments.exitLease(node,0,false);
    getNativeHost().setHitMode(node,this.through.has(node)?1:0);
    this.a11y.semantics?.subtreeChanged(node);
  }
  startExit(node:number,mode:'sync'|'wait'|'popLayout'):void | Promise<void> {
    if (D.kindOf(node) === D.MARKER) return;
    this.a11y.semantics?.exiting(node);
    I.cancelCapturesInside(node);
    // A listener of the pointer or, below, of the focus may have taken it away.
    if (!D.isValid(node)) return;
    this.exiting.add(node);this.watchBlocked();
    getNativeHost().setHitMode(node,2);
    if(this.hasFocus(node))I.blur(I.activeElement());
    if (!D.isValid(node)) return;
    this.a11y.semantics?.subtreeChanged(node);
    // The computed field after the style columns includes overlays and dynamic classes.
    if (D.kindOf(node) !== 4 && (D.styleField(node,STYLE_FIELDS) || mode === 'popLayout'))
      return this.session.beginExit(node,mode === 'popLayout');
  }
  requestFrame(fn:(time:number)=>void):void{requestAnimationFrame(fn);}
  now():number{return frameNow();}
  timer(fn:()=>void,ms:number):number{return setTimeout(()=>this.context?this.context.event(fn):fn(),ms) as unknown as number;}
  cancelTimer(id:number):void{clearTimeout(id);}
  override setLanguage(tag:string):void { this.session.compositor.setLanguage(tag); }
  /** dark: variants and semantic colors are resolved in Rust from one app-wide flag. */
  override setColorScheme(setting:'light'|'dark'|'system',resolved:'light'|'dark'):void{
    this.session.userScheme=setting;
    this.session.compositor.setDark(resolved==='dark');
  }
  // ───── NativeTree (what the semantics read beyond the node layer) ─────
  createdKind(node:number):string|undefined{return this.scrollNodes.has(node)?'scroll':undefined;}
  semanticChildren(node:number):number[]{
    const out:number[]=[];
    for(let n=D.firstChildOf(node);n!==0;n=D.nextSiblingOf(n))if(n!==this.parking)out.push(n);
    return out;
  }
  isExiting(node:number):boolean{return this.exiting.has(node);}
  interactive(node:number):boolean{const list=this.session.listenersBySlot[slotOf(node)];return list!==undefined&&INTERACTIVE.some(kind=>list.get(kind)!==undefined);}
  /** A span with handlers is its own node for a screen reader (a11y/inline.ts). */
  private spanChanged(node:number,before:boolean):void{if(this.a11y.semantics&&D.isValid(node)&&D.kindOf(node)===2&&this.interactive(node)!==before)this.a11y.semantics.subtreeChanged(node);}
  isInert(node:number):boolean{const st=I.inputState();return this.inert.has(node)||this.contentInert&&node!==st.layer&&node!==st.upper&&D.parentOf(node)===st.root;}
  hintOf(node:number,name:string):string|null{return this.hints.get(node)?.get(name)??null;}
  override shiftScroll(node:number,dx:number,dy:number):void{if(D.isValid(node))getNativeHost().scrollTo(node,dx,dy,(dx===0?0:1)|(dy===0?0:2)|SHIFT_SCROLL,false,false);}
  override setSemanticHint(node:number,name:string,value:string|null):void{
    let map=this.hints.get(node);
    if(value===null)map?.delete(name);else{if(map===undefined)this.hints.set(node,map=new Map<string,string>());map.set(name,value);}
    this.a11y.semantics?.subtreeChanged(node);
  }
  /** A screen reader's SetTextSelection (A1b): the caret / selection, set like setSelectionRange. */
  accessibilitySetSelection(node:number,anchor:number,focus:number):void{
    const edit=this.editors.get(node);if(!edit||edit.disabled||this.exiting.has(node))return;
    this.select(edit,anchor,focus);
  }
  /** A screen reader's ReplaceSelectedText (AT-SPI InsertText / DeleteText, macOS AXSelectedText): the selection replaced as one
   *  user edit — one undo step, the caret after the new text. */
  accessibilityReplaceSelection(node:number,text:string):void{
    const edit=this.editors.get(node);if(!edit||edit.disabled||edit.readOnly||this.exiting.has(node))return;
    const s=edit.session;
    if(s!==null){
      // With a session the T0 EditCore replaces its own selection (origin A11y: filtered, undoable; beforeinput / input come back in the batch)
      if(this.session.segments.edit(K.Accessibility,s.sid,1,0,0,0,0,0,"",text).values[0])this.pump();
      this.commitInput(node);
    }else{
      const cur=edit.mirror.text,a=Math.max(0,Math.min(cur.length,edit.mirror.selectionStart)),b=Math.max(a,Math.min(cur.length,edit.mirror.selectionEnd));
      if(a===b&&text==='')return;
      this.program(edit,cur.substring(0,a)+text+cur.substring(b));this.select(edit,a+text.length,a+text.length);edit.touched=true;
      I.emit(node,'input',{data:text===''?null:text,inputType:text===''?'deleteContent':'insertText',isComposing:false,start:a,end:b});
      this.commitRewrite(node,cur);
    }
  }
  /** A screen reader's SetValue: the whole value replaced as a user edit — input, then change (no session needed). */
  accessibilitySetValue(node:number,value:string):void{
    const edit=this.editors.get(node);if(!edit||edit.disabled||edit.readOnly||this.exiting.has(node))return;
    const before=edit.mirror.text;if(before===value)return;
    const s=edit.session;
    if(s!==null){
      // With a session the EditCore on T0 is the authority: the E1 accessibility hook replaces the whole text (origin A11y: filtered,
      // undoable; beforeinput / input come back in the batch)
      if(this.session.segments.edit(K.Accessibility,s.sid,0,0,0,0,0,0,"",value).values[0])this.pump();
      this.commitInput(node);
    }else{
      this.program(edit,value);edit.touched=true;
      I.emit(node,'input',{data:value,inputType:'insertReplacementText',isComposing:false,start:0,end:before.length});
      this.commitRewrite(node,before);
    }
  }
  dispose():void{
    const hosts=this.session.windowHosts,at=hosts.indexOf(this);
    if(at>=0)hosts.splice(at,1);
    if(this.session.back===this.back){this.publishBack(false,false);this.session.back=undefined;}
    this.pendingRestore.length=0;this.a11y.dispose();this.stopWindow?.();this.stopWindow=undefined;this.stopBlocking?.();this.stopBlocking=undefined;this.inert.clear();this.contentInert=false;this.stopWindowKeys();this.stopFocus();this.stopEdit();for(const edit of this.editors.values()){edit.unregister();this.session.segments.edit(K.Detach,edit.node);}this.bySid.clear();this.editors.clear();this.observer.disconnect();this.resize.dispose();this.focusWatchers.clear();if(this.parking&&D.isValid(this.parking))D.remove(this.parking);}
}
