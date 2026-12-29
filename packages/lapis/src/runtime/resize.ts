import type { DOMRect, Element } from '../dom/dom-types.js';
import { guard } from './callbacks.js';
import { currentOwner } from '../signals/core.js';
export interface ResizeObserverEntry { readonly target: Element; readonly contentRect: DOMRect }
export type ResizeObserverCallback = (entries: readonly ResizeObserverEntry[], observer: ResizeObserver) => void;
interface Target { hub: ResizeHub; connected: () => boolean; measure: () => DOMRect; subscribers: number }
const targets = new WeakMap<Element, Target>();
/** Shared delivery rules; browsers supply notifications, testing supplies explicit sizes. */
export class ResizeHub {
  constructor(readonly request?: (element: Element) => void, readonly release?: (element: Element) => void) {}
  readonly observers = new Set<ResizeObserver>();
  private delivering = false;
  register(element: Element, connected: () => boolean, measure: () => DOMRect): void { targets.set(element, { hub: this, connected, measure, subscribers: 0 }); }
  flush(limit=4): number {
    if (this.delivering) return 0;
    this.delivering = true;
    let rounds=0;
    try {
      for (let round = 0; round < limit; round++) {
        const deliveries = [...this.observers].map(observer => ({ observer, entries: observer.collect(this) }));
        if (!deliveries.some(delivery => delivery.entries.length)) break;
        rounds++;
        for (const { observer, entries } of deliveries) if (entries.length) {
          observer.deliver(entries);
        }
      }
    } finally { this.delivering = false; }
    return rounds;
  }
  dispose(): void { for (const observer of [...this.observers]) observer.detach(this); }
}
export class ResizeObserver {
  private readonly counts = new Map<ResizeHub, number>();
  private readonly observed = new Map<Element, { target: Target; width?: number; height?: number }>();
  private readonly owner = currentOwner();
  constructor(readonly callback: ResizeObserverCallback) {}
  observe(element: Element): void {
    if (this.observed.has(element)) return;
    const target = targets.get(element);
    if (!target) throw new TypeError('ResizeObserver target must be a UI element');
    const hub = target.hub;
    hub.request?.(element);
    target.subscribers++;
    this.observed.set(element, { target });
    this.counts.set(hub, (this.counts.get(hub) ?? 0) + 1);
    hub.observers.add(this);
  }
  unobserve(element: Element): void {
    const entry = this.observed.get(element); this.observed.delete(element);
    if (!entry) return;
    const hub = entry.target.hub;
    if (--entry.target.subscribers === 0) hub.release?.(element);
    const count = this.counts.get(hub)! - 1;
    if (count) this.counts.set(hub, count);
    else { this.counts.delete(hub); hub.observers.delete(this); }
  }
  disconnect(): void { for (const element of this.observed.keys()) this.unobserve(element); }
  detach(hub: ResizeHub): void { for (const [element, entry] of this.observed) if (entry.target.hub === hub) this.unobserve(element); }
  deliver(entries: ResizeObserverEntry[]): void {
    const active=entries.filter(entry=>this.observed.has(entry.target)&&targets.get(entry.target)!.connected());
    if(active.length)guard(()=>this.callback(active,this),this.owner);
  }
  collect(hub: ResizeHub): ResizeObserverEntry[] {
    const entries: ResizeObserverEntry[] = [];
    for (const [element, entry] of this.observed) {
      if (entry.target.hub !== hub || !entry.target.connected()) continue;
      const rect = entry.target.measure();
      if (rect.width === entry.width && rect.height === entry.height) continue;
      entry.width = rect.width; entry.height = rect.height;
      entries.push({ target: element, contentRect: rect });
    }
    return entries;
  }
}
