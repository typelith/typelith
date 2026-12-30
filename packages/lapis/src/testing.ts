import { activates, activationKey } from './a11y/roles.js';
import * as elements from './dom/elements.js';
import type { RenderOptions, WindowData } from './window/window.js';
import type { Window, PointerType, WheelPhase } from './dom/dom-types.js';
import type { Element } from './dom/dom-types.js';
import { renderHost } from './runtime/runtime.js';
import type { App, Renderer } from './runtime/runtime.js';
import type { Child } from './types.js';
import type { ElementKind } from './host/protocol/contract.js';
import { TestingHost, type TestBox, type MemoryNode } from './host/testing/testing.js';
import { checkCompositorFns } from './motion/values.js';
import { evalIr } from './motion/vm.js';
import { testingSemantics } from './host/testing/testing-a11y.js';
import { buildTree, computeNode, inTree } from './a11y/tree.js';
import type { AccessibleNode, Checked } from './a11y/tree.js';
import { performAction } from './a11y/actions.js';
import type { A11yAction, A11yActionData } from './a11y/actions.js';
import { matchText, matchesRole, snapshot, walk } from './a11y/query.js';
import type { ByRoleOptions, SnapshotOptions, TextMatch } from './a11y/query.js';
import type { Announcement } from './a11y/live.js';
import type { AriaRole } from './a11y/aria.js';
export type { A11yAction, A11yActionData } from './a11y/actions.js';
export type { ByRoleOptions, SnapshotOptions, TextMatch } from './a11y/query.js';
export type { Announcement, Politeness } from './a11y/live.js';
export type { Checked } from './a11y/tree.js';
export type { ElementKind } from './host/protocol/contract.js';
/** An element kind, a built-in element component, or 'button': a headless button (a view with role button). */
export type TestElementKind = ElementKind | 'button' | (typeof elements)[keyof typeof elements];
function elementKind(kind:TestElementKind):ElementKind|'button' {
  if(typeof kind==='string')return kind;
  for(const [name,component] of Object.entries(elements))if(component===kind)return name.toLowerCase() as ElementKind;
  throw new Error('Expected a built-in element component');
}
/** States of a node as a screen reader gets them (absent when they do not apply). */
export interface AccessibleStates {
  focused:boolean; focusable:boolean; disabled:boolean; required:boolean; invalid:boolean; readonly:boolean; busy:boolean; modal:boolean; multiline:boolean; multiselectable:boolean;
  checked?:Checked; pressed?:Checked; selected?:boolean; expanded?:boolean; level?:number; posinset?:number; setsize?:number; current?:string; orientation?:string; hasPopup?:string;
  valueNow?:number; valueMin?:number; valueMax?:number; live?:string; atomic?:boolean; placeholder?:string;
}
/** A node's semantics. `platformRole` is the AccessKit role the native hosts send. */
export interface AccessibleInfo { readonly role:string; readonly platformRole:string; readonly name:string; readonly description:string; readonly value:string|null; readonly hidden:boolean; readonly states:AccessibleStates; readonly actions:readonly string[] }
/** Roles a query can ask for: the ARIA roles plus `window` (the root), `text` (static text) and `scrollview` (Scroll). */
export type QueryRole = AriaRole | 'window' | 'text' | 'scrollview';
export interface TextQueryOptions { hidden?:boolean }
/** Queries by what a screen reader sees. `get*` throw unless exactly one
 *  node matches, `getAll*` unless at least one does, `query*` return null / [], `find*` settle() first when nothing matches yet. */
export interface Queries {
  getByRole(role:QueryRole,options?:ByRoleOptions):TestNode; getAllByRole(role:QueryRole,options?:ByRoleOptions):TestNode[];
  queryByRole(role:QueryRole,options?:ByRoleOptions):TestNode|null; queryAllByRole(role:QueryRole,options?:ByRoleOptions):TestNode[];
  findByRole(role:QueryRole,options?:ByRoleOptions):Promise<TestNode>; findAllByRole(role:QueryRole,options?:ByRoleOptions):Promise<TestNode[]>;
  /** Nodes named by aria-labelledby, aria-label, alt or placeholder (not by their content). */
  getByLabelText(text:TextMatch,options?:TextQueryOptions):TestNode; getAllByLabelText(text:TextMatch,options?:TextQueryOptions):TestNode[];
  queryByLabelText(text:TextMatch,options?:TextQueryOptions):TestNode|null; queryAllByLabelText(text:TextMatch,options?:TextQueryOptions):TestNode[];
  findByLabelText(text:TextMatch,options?:TextQueryOptions):Promise<TestNode>; findAllByLabelText(text:TextMatch,options?:TextQueryOptions):Promise<TestNode[]>;
  /** Static text runs, and nodes whose presentational children give their name (a button's text finds the button). */
  getByText(text:TextMatch,options?:TextQueryOptions):TestNode; getAllByText(text:TextMatch,options?:TextQueryOptions):TestNode[];
  queryByText(text:TextMatch,options?:TextQueryOptions):TestNode|null; queryAllByText(text:TextMatch,options?:TextQueryOptions):TestNode[];
  findByText(text:TextMatch,options?:TextQueryOptions):Promise<TestNode>; findAllByText(text:TextMatch,options?:TextQueryOptions):Promise<TestNode[]>;
  /** Text snapshot of the subtree (`- role "name" [states]`), like Playwright's ARIA snapshot. */
  accessibilityTree(options?:SnapshotOptions):string;
}
/** Simulated IME marked-text sequence on a field: `box.ime().compose('n').compose('ni',{select:[2,2]}).commit('x')`. */
export interface ImeDriver { compose(text:string,options?:{select?:readonly [number,number]}):ImeDriver; commit(text:string):ImeDriver; cancel():ImeDriver }
export interface TestNode { readonly text:string; readonly element:MemoryNode; readonly a11y:AccessibleInfo; perform(action:A11yAction,data?:A11yActionData):boolean; click():void; type(s:string):void; key(k:string,modifiers?:{shiftKey?:boolean}):void; focus():void; blur():void; scroll(y:number):void;
  pointer(kind:'pointerdown'|'pointermove'|'pointerup'|'pointercancel',x:number,y:number,id?:number,type?:PointerType,options?:{button?:number;pressure?:number;width?:number;height?:number;isPrimary?:boolean;ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean;altKey?:boolean}):void;
  wheel(deltaX:number,deltaY:number,options?:{clientX?:number;clientY?:number;ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean;altKey?:boolean;precise?:boolean;phase?:WheelPhase;deltaMode?:number}):void;
  /** IME composition on this field (filters skip the composition and apply on commit). */
  ime():ImeDriver;
  /** Set the field selection (like a pointer selection). */
  select(start:number,end:number):void }
interface Query {text?:string;id?:string;label?:string}
/** `motion`: 'instant' (default) jumps animations to their targets and finishes exit animations synchronously; 'clock' animates on the
 *  virtual clock that `advance(ms)` moves. */
export interface TestOptions extends RenderOptions {
  sizes?: Readonly<Record<string, TestBox>>;
  motion?: 'instant'|'clock';
  /** A class outside the registered class table (the compiler's collections module / registerWebClasses) throws, also on later changes. Default off. */
  strictClasses?: boolean;
  /** Activate the accessibility semantics right after the first render (otherwise the first semantic query does; announcements only
   *  cover changes after activation). */
  accessibility?: boolean;
  /** Record host operations for log() (default true). false keeps no log (log() stays empty): for benchmarks, so they do not measure
   *  the harness's own allocation and GC. */
  log?: boolean;
}
export interface TestApp extends App, Queries {
  readonly haptics: readonly import('./host/native/native-menu.js').HapticKind[];
  /** Announcements of the live regions since the semantics were activated. Polite ones arrive 120 ms after the last change
   *  (advance the clock); assertive ones at the end of the change's frame. */
  announcements():Announcement[];readonly window:Window;setWindow(data:Partial<WindowData>):void;setSize(element:Element,width:number,height:number):void;flushResize():void;find(kind:TestElementKind,q?:Query):TestNode;findAll(kind:TestElementKind,q?:Query):TestNode[];log():string[];advance(ms:number):void;settle():Promise<void>}
class NodeHandle implements TestNode {
  constructor(readonly host:TestingHost,readonly id:number) {}
  get text():string {return this.host.text(this.id);}
  get element():MemoryNode {return this.host.element(this.id);}
  get a11y():AccessibleInfo {
    const {source}=testingSemantics(this.host);
    if(!inTree(source,this.id))throw new Error('Node '+this.id+' is not in the accessibility tree (inside a presentational role, an empty or merged text node, or detached)');
    return info(computeNode(source,this.id),this.host.active===this.id);
  }
  /** A screen reader action, routed like the native hosts route the platform's; false when it was dropped. */
  perform(action:A11yAction,data?:A11yActionData):boolean {const {semantics,source}=testingSemantics(this.host);const done=performAction(source,source,this.id,action,data);semantics.flush();return done;}
  pointer(kind:'pointerdown'|'pointermove'|'pointerup'|'pointercancel',x:number,y:number,id=1,type:PointerType='mouse',options?:{button?:number;pressure?:number;width?:number;height?:number;isPrimary?:boolean;ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean;altKey?:boolean}):void{this.host.pointer(this.id,kind,x,y,id,type,options);}
  wheel(deltaX:number,deltaY:number,options?:{clientX?:number;clientY?:number;ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean;altKey?:boolean;precise?:boolean;phase?:WheelPhase;deltaMode?:number}):void{this.host.wheel(this.id,deltaX,deltaY,options);}
  click():void {
    const node=this.host.element(this.id);
    if(this.host.blocked(this.id)||node.attributes.has('disabled'))return;
    const down=this.host.fire(this.id,'pointerdown');
    if(!down.defaultPrevented && (node.kind==='input'||node.kind==='textarea'||node.kind==='link'||node.attributes.has('tabIndex')||activates(node.attributes.get('role')??'')))node.focus();
    this.host.fire(this.id,'pointerup');if(!this.host.ariaDisabled(this.id))this.host.fire(this.id,'click');
  }
  type(s:string):void {for(const char of s)this.key(char);this.host.fire(this.id,'change');}
  key(key:string,modifiers?:{shiftKey?:boolean}):void {
    const shift=modifiers?.shiftKey===true;
    const node=this.host.element(this.id);
    if(this.host.blocked(this.id)||node.attributes.has('disabled'))return;
    const event=this.host.fire(this.id,'keydown',key,null,0,null,shift);
    const action = activationKey(key, true, false);
    let armed = false;
    if(!event.defaultPrevented) {
      if(key==='Tab') {
        // Tree order of the focusable nodes with tabIndex >= 0 (as on the other hosts); Shift+Tab goes back.
        const order=this.host.tabOrder(0),index=order.indexOf(this.id);
        const next=order[shift?(index<=0?order.length-1:index-1):(index+1)%order.length];if(next!==undefined)this.host.element(next).focus();
      } else if(!event.isComposing && action && node.kind==='view' && activates(node.attributes.get('role') ?? '')) {
        if (!this.host.ariaDisabled(this.id)) {
          if (action === 'arm') armed = true;
          else this.host.pointer(this.id,'click',0,0,-1);
        }
      } else if(key==='ContextMenu'||(key==='F10'&&shift)) {
        // The ContextMenu key and Shift+F10 ask for the focused element's context menu, as on the native hosts (host/input/input.ts)
        this.host.fireMenuKey(this.id);
      } else if(key==='Enter'&&node.kind==='link') {
        // Enter activates a link (Space does not, as in browsers); aria-disabled ones are not activated
        if(!this.host.ariaDisabled(this.id))this.host.pointer(this.id,'click',0,0,-1);
      } else this.host.editKey(this.id,key,shift);
    }
    const up = this.host.fire(this.id,'keyup',key);
    if (activationKey(key, false, armed) === 'click' && !up.defaultPrevented && !up.isComposing &&
        !this.host.blocked(this.id) && !node.attributes.has('disabled') && !this.host.ariaDisabled(this.id) &&
        activates(node.attributes.get('role') ?? '')) this.host.pointer(this.id,'click',0,0,-1);
  }
  ime():ImeDriver {
    const host=this.host,id=this.id;
    const driver:ImeDriver={
      compose:(text,options)=>{host.compose(id,text,options?.select);return driver;},
      commit:text=>{host.commit(id,text);return driver;},
      cancel:()=>{host.cancel(id);return driver;},
    };
    return driver;
  }
  select(start:number,end:number):void {const node=this.host.element(this.id);if(start<=end)node.setSelectionRange(start,end,'forward');else node.setSelectionRange(end,start,'backward');}
  focus():void {this.element.focus();}
  blur():void {this.element.blur();}
  scroll(y:number):void {const event=this.host.fire(this.id,'wheel','',null,y);if(!event.defaultPrevented)this.element.scrollTo(0,y);}
}
function info(record:AccessibleNode,focused:boolean):AccessibleInfo {
  const states:AccessibleStates={focused,focusable:record.focusable,disabled:record.disabled,required:record.required,invalid:record.invalid,readonly:record.readonly,busy:record.busy,modal:record.modal,multiline:record.multiline,multiselectable:record.multiselectable};
  if(record.checked!==null)states.checked=record.checked; if(record.pressed!==null)states.pressed=record.pressed; if(record.selected!==null)states.selected=record.selected;
  if(record.expanded!==null)states.expanded=record.expanded; if(record.level!==null)states.level=record.level; if(record.posinset!==null)states.posinset=record.posinset;
  if(record.setsize!==null)states.setsize=record.setsize; if(record.current!==null)states.current=record.current; if(record.orientation!==null)states.orientation=record.orientation;
  if(record.hasPopup!==null)states.hasPopup=record.hasPopup; if(record.valueNow!==null)states.valueNow=record.valueNow; if(record.valueMin!==null)states.valueMin=record.valueMin;
  if(record.valueMax!==null)states.valueMax=record.valueMax; if(record.live!==null){states.live=record.live;states.atomic=record.atomic;} if(record.placeholder!==null)states.placeholder=record.placeholder;
  return {role:record.role,platformRole:record.platformRole,name:record.name,description:record.description,value:record.value,hidden:record.hidden,states,actions:record.actions.slice()};
}
const settlers=new WeakMap<TestingHost,()=>Promise<void>>();
function quote(match:TextMatch):string {return typeof match==='string'?JSON.stringify(match):String(match);}
function describeQuery(role:string,options:ByRoleOptions):string {
  let out='role "'+role+'"';
  if(options.name!==undefined)out+=' and name '+quote(options.name);
  for(const key of ['description','checked','pressed','selected','expanded','disabled','current','level'] as const)if(options[key]!==undefined)out+=' and '+key+' '+(key==='description'?quote(options.description!):String(options[key]));
  if(options.value!==undefined)out+=' and value '+JSON.stringify(options.value);
  return out;
}
/** The semantic queries below one node of a testing host (`within`, and the app itself at the root). */
class SemanticQueries implements Queries {
  constructor(readonly host:TestingHost,readonly root:number) {}
  private records():ReadonlyMap<number,AccessibleNode> {const {semantics,source}=testingSemantics(this.host);semantics.flush();return buildTree(source);}
  private all(hidden:boolean,test:(record:AccessibleNode)=>boolean):TestNode[] {
    const records=this.records();
    if(!records.has(this.root))throw new Error('Node '+this.root+' is not in the accessibility tree');
    return walk(records,this.root,hidden).filter(test).map(record=>new NodeHandle(this.host,record.id));
  }
  private fail(what:string,count:number,hidden:boolean):Error {
    return new Error((count===0?'Unable to find a node with '+what:'Found '+count+' nodes with '+what+' (use getAll* or narrow the query)')+'\n\nAccessibility tree:\n'+this.accessibilityTree({hidden}));
  }
  private one(found:TestNode[],what:string,hidden:boolean):TestNode {if(found.length!==1)throw this.fail(what,found.length,hidden);return found[0]!;}
  private some(found:TestNode[],what:string,hidden:boolean):TestNode[] {if(found.length===0)throw this.fail(what,0,hidden);return found;}
  private async later<T>(run:()=>T):Promise<T> {try{return run();}catch(first){const settle=settlers.get(this.host);if(settle===undefined)throw first;await settle();return run();}}
  queryAllByRole(role:QueryRole,options:ByRoleOptions={}):TestNode[] {return this.all(options.hidden===true,record=>matchesRole(record,role,options));}
  queryByRole(role:QueryRole,options:ByRoleOptions={}):TestNode|null {const found=this.queryAllByRole(role,options);if(found.length>1)throw this.fail(describeQuery(role,options),found.length,options.hidden===true);return found[0]??null;}
  getAllByRole(role:QueryRole,options:ByRoleOptions={}):TestNode[] {return this.some(this.queryAllByRole(role,options),describeQuery(role,options),options.hidden===true);}
  getByRole(role:QueryRole,options:ByRoleOptions={}):TestNode {return this.one(this.queryAllByRole(role,options),describeQuery(role,options),options.hidden===true);}
  findByRole(role:QueryRole,options:ByRoleOptions={}):Promise<TestNode> {return this.later(()=>this.getByRole(role,options));}
  findAllByRole(role:QueryRole,options:ByRoleOptions={}):Promise<TestNode[]> {return this.later(()=>this.getAllByRole(role,options));}
  queryAllByLabelText(text:TextMatch,options:TextQueryOptions={}):TestNode[] {return this.all(options.hidden===true,record=>record.nameFrom!=='content'&&record.nameFrom!=='none'&&matchText(text,record.name));}
  queryByLabelText(text:TextMatch,options:TextQueryOptions={}):TestNode|null {const found=this.queryAllByLabelText(text,options);if(found.length>1)throw this.fail('label '+quote(text),found.length,options.hidden===true);return found[0]??null;}
  getAllByLabelText(text:TextMatch,options:TextQueryOptions={}):TestNode[] {return this.some(this.queryAllByLabelText(text,options),'label '+quote(text),options.hidden===true);}
  getByLabelText(text:TextMatch,options:TextQueryOptions={}):TestNode {return this.one(this.queryAllByLabelText(text,options),'label '+quote(text),options.hidden===true);}
  findByLabelText(text:TextMatch,options:TextQueryOptions={}):Promise<TestNode> {return this.later(()=>this.getByLabelText(text,options));}
  findAllByLabelText(text:TextMatch,options:TextQueryOptions={}):Promise<TestNode[]> {return this.later(()=>this.getAllByLabelText(text,options));}
  queryAllByText(text:TextMatch,options:TextQueryOptions={}):TestNode[] {return this.all(options.hidden===true,record=>(record.role==='text'||record.nameFrom==='content'&&record.children.length===0)&&matchText(text,record.name));}
  queryByText(text:TextMatch,options:TextQueryOptions={}):TestNode|null {const found=this.queryAllByText(text,options);if(found.length>1)throw this.fail('text '+quote(text),found.length,options.hidden===true);return found[0]??null;}
  getAllByText(text:TextMatch,options:TextQueryOptions={}):TestNode[] {return this.some(this.queryAllByText(text,options),'text '+quote(text),options.hidden===true);}
  getByText(text:TextMatch,options:TextQueryOptions={}):TestNode {return this.one(this.queryAllByText(text,options),'text '+quote(text),options.hidden===true);}
  findByText(text:TextMatch,options:TextQueryOptions={}):Promise<TestNode> {return this.later(()=>this.getByText(text,options));}
  findAllByText(text:TextMatch,options:TextQueryOptions={}):Promise<TestNode[]> {return this.later(()=>this.getAllByText(text,options));}
  accessibilityTree(options:SnapshotOptions={}):string {return snapshot(this.records(),this.root,options);}
}
/** Queries scoped to `node`'s subtree. */
export function within(node:TestNode):Queries {
  if(!(node instanceof NodeHandle))throw new Error('within() takes a node from a @lapisui/core/testing query');
  return new SemanticQueries(node.host,node.id);
}
class TestApplication extends SemanticQueries implements TestApp {
  constructor(readonly app:App,host:TestingHost) {super(host,0);settlers.set(host,()=>this.settle());}
  get haptics() { return this.host.haptics; }
  announcements():Announcement[] {const {semantics}=testingSemantics(this.host);semantics.flush();return semantics.announcements().slice();}
  findAll(kind:TestElementKind,q?:Query):TestNode[] {
    const name=elementKind(kind);
    const found:TestNode[]=[];
    const visit=(id:number):void=>{
      const node=this.host.nodes[id]!;
      const kindMatches=name==='button'?node.kind==='view'&&node.attributes.get('role')==='button':node.kind===name;
      if(!node.exiting&&kindMatches && (q?.text===undefined||this.host.text(id)===q.text) && (q?.id===undefined||node.attributes.get('id')===q.id) && (q?.label===undefined||node.attributes.get('aria-label')===q.label))found.push(new NodeHandle(this.host,id));
      for(const child of node.children)visit(child);
    };visit(0);return found;
  }
  find(kind:TestElementKind,q?:Query):TestNode {const found=this.findAll(kind,q);if(found.length!==1)throw new Error('Expected one '+kind+', found '+found.length);return found[0]!;}
  get window():Window {return this.host.context!.window.view;}
  setWindow(data:Partial<WindowData>):void {this.host.context!.window.update(data);}
  setSize(element:Element,width:number,height:number):void {this.host.setSize(this.host.target(element),width,height);}
  flushResize():void {this.host.resize.flush();}
  advance(ms:number):void{this.host.advance(ms);}
  log():string[] {return this.host.log();}
  refresh():void{this.app.refresh();}
  /** Run until nothing is in flight: microtasks (effects and promise callbacks), Await sources, delayed `wait` mounts, exits and
   *  cleanup. With motion 'clock' the virtual clock advances to the next timer while work is pending, so animations finish.
   *  Rejects with exit / cleanup failures. */
  async settle():Promise<void>{
    const renderer=this.host.context!.renderer as Renderer<number>;
    for(let round=0;;round++){
      if(round>100000)throw new Error('settle: work is still pending (an animation or exit that never finishes?)');
      for(let i=0;i<8;i++)await Promise.resolve();
      const pending=renderer.inFlight();
      if(pending.length===0)break;
      const next=this.host.motion==='clock'?this.host.nextTimer():undefined;
      if(next!==undefined){this.host.advance(Math.max(0,next-this.host.now()));continue;}
      await Promise.allSettled(pending);
    }
    renderer.takeErrors();
  }
  dispose():void {this.app.dispose();}
  [Symbol.dispose]():void {this.dispose();}
  [Symbol.asyncDispose]():Promise<void> {return this.app[Symbol.asyncDispose]();}
}
export function renderTest(fn:()=>Child,options:TestOptions={}):TestApp {
  const host=new TestingHost(options.sizes,options.motion??'instant',options.strictClasses===true);host.logging=options.log!==false;
  host.startMotion();
  // derived (script) values in tests also run the ir and warn when it differs from fn (as Web dev builds do)
  checkCompositorFns(evalIr);
  const app=new TestApplication(renderHost(fn,host,0,options),host);
  try { host.resize.flush();if(options.accessibility===true)testingSemantics(host);return app; }
  catch (error) { app.dispose();throw error; }
}

export { renderNativeTest } from '#native-test';
/** Whether an element is still mounted (a driver skips a node a re-render removed). */
export { isElementMounted } from './runtime/runtime.js';
export type { NativeTestApp, NativeTestOptions } from './window/surface.js';
