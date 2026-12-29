import type { Element, Event } from './dom-types.js';
import { batch, untracked } from '../signals/index.js';
import { currentOwner } from '../signals/core.js';
import { guard } from '../runtime/callbacks.js';
import type { UiEventName } from '../host/protocol/contract.js';
/** Default flags for events created by the native and memory hosts. */
export function bubbles(type: string): boolean {
  return type !== 'pointerenter' && type !== 'pointerleave' && type !== 'focus' && type !== 'blur'
    && type !== 'scroll' && type !== 'load' && type !== 'error' && type !== 'selectionchange';
}
export function cancelable(type: string): boolean {
  return type === 'click' || type === 'dblclick' || type === 'contextmenu' || type === 'pointerdown'
    || type === 'pointermove' || type === 'pointerup' || type === 'keydown' || type === 'keyup'
    || type === 'wheel' || type === 'beforeinput';
}
/** Hosts supply mutation of the real event, so web handlers receive the browser object. */
export interface EventControl { event:Event; setCurrent(element:Element|null):void; stopped():boolean; immediateStopped():boolean; finish():void }
export class Listener {
  readonly owner = currentOwner();
  removed = false;
  constructor(readonly kind:UiEventName,readonly handler:(e:Event)=>void) {}
  static remove(list:Listener[],kind:UiEventName,handler:(e:Event)=>void):void {
    const index=list.findIndex(entry=>entry.kind===kind&&entry.handler===handler);
    if(index<0)return;
    // Snapshots retain this registration, even if the same callback is added again.
    list[index]!.removed=true;
    list.splice(index,1);
  }
}
/** The handlers that make an element something to act on. */
export const INTERACTIVE:readonly UiEventName[]=['click','dblclick','contextmenu','pointerdown','pointerup','pointermove','keydown','keyup'];
export class Dispatcher<N> {
  readonly dismissed = new DismissedPointers();
  private readonly listeners=new Map<N,Listener[]>();
  constructor(readonly parent:(node:N)=>N|null,readonly element:(node:N)=>Element,readonly disposed:()=>boolean) {}
  listen(node:N,kind:UiEventName,handler:(e:Event)=>void):void {
    const list:Listener[]=this.listeners.get(node)??[];
    list.push(new Listener(kind,handler));this.listeners.set(node,list);
  }
  remove(node:N):void {
    for(const entry of this.listeners.get(node)??[])entry.removed=true;
    this.listeners.delete(node);
  }
  /** The node has a pointer, click or key handler (such a span is its own accessibility node). */
  interactive(node:N):boolean { return this.listeners.get(node)?.some(entry=>INTERACTIVE.includes(entry.kind))??false; }
  unlisten(node:N,kind:UiEventName,handler:(e:Event)=>void):void {
    const list=this.listeners.get(node);
    if(!list)return;
    Listener.remove(list,kind,handler);
    if(!list.length)this.listeners.delete(node);
  }
  dispatch(node:N,kind:UiEventName,control:EventControl,disabled?: (node:N)=>boolean):void {
    if (this.dismissed.consumes(kind, (control.event as import('./dom-types.js').PointerEvent).pointerId ?? 1)) {
      control.event.preventDefault();
      control.event.stopPropagation();
      control.finish();
      return;
    }
    // Snapshot the path before handlers mutate or remove the tree.
    const path:N[]=[];
    let current:N|null=node;
    // A non-bubbling event (focus, blur, scroll, pointerenter/leave, load, error) reaches only its target (N6).
    while(current!==null) { path.push(current); if(!control.event.bubbles)break; current=this.parent(current); }
    try {
      for(const target of path) {
        if(disabled?.(target))break;
        for(const entry of this.listeners.get(target)?.filter(entry=>entry.kind===kind)??[]) {
          if(this.disposed())return;
          if(entry.removed)continue;
          control.setCurrent(this.element(target));
          guard(()=>batch(()=>untracked(()=>entry.handler(control.event))),entry.owner);
          if(control.immediateStopped())break;
        }
        if(control.stopped()) break;
      }
    } finally { control.setCurrent(null); control.finish(); }
  }
}

/** A modal press may unmount the target before pointerup. Keep the sequence
 * on the input session until click, cancellation or reuse of the pointer. */
export class DismissedPointers {
  private readonly ids = new Set<number>();
  swallow(id: number): void { this.ids.add(id); }
  consumes(kind: string, id: number): boolean {
    if (kind === 'pointerdown') { this.ids.delete(id); return false; }
    if (!this.ids.has(id)) return false;
    if (kind === 'pointercancel' || kind === 'click') return this.ids.delete(id);
    return kind === 'pointerup';
  }
}
