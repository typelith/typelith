import type { Element } from '../../dom/dom-types.js';

export type BackKind = 'BackBegin' | 'BackProgress' | 'BackCancel' | 'BackCommit' | 'BackInvoke';
export interface BackEvent {
  kind: BackKind;
  progress: number;
  edge: 'left' | 'right';
}
export type BackLayer = 'overlay' | 'nested' | 'tab';
interface Route {
  owner: Element;
  layer: BackLayer;
  horizontal: boolean;
  handle: (event: BackEvent) => void;
  /** Keeps its place in the chain while off. */
  off?: boolean;
}

/** Only enabled routes register. A gesture stays with its original recipient.
 * A replacement layer must never receive the tail of an earlier gesture. */
export class BackChain {
  private readonly routes: Route[] = [];
  private tracking: Route | undefined;
  private composing = false;
  private enabled = false;
  private horizontal = false;
  constructor(private readonly focus: () => Element | null,
              private readonly cancelIme: () => void,
              private readonly publish: (enabled: boolean, horizontal: boolean) => void) {}

  add(route: Route): () => void {
    this.routes.push(route);
    this.refresh();
    return () => {
      const i = this.routes.indexOf(route);
      if (i < 0) return;
      this.routes.splice(i, 1);
      this.refresh();
    };
  }
  remove(owner: Element): void {
    let changed = false;
    for (let i = this.routes.length - 1; i >= 0; --i) {
      if (this.routes[i]!.owner === owner) {
        this.routes.splice(i, 1);
        changed = true;
      }
    }
    if (changed) this.refresh();
  }
  private target(): Route | undefined {
    let tab: Route | undefined, nested: Route | undefined;
    if (!this.routes.length) return undefined;
    const focus = this.focus();
    for (let i = this.routes.length - 1; i >= 0; --i) {
      const route = this.routes[i]!;
      if (route.off) continue;
      if (route.layer === 'overlay') return route;
      if (route.layer === 'tab') tab ??= route;
      else if (focus && route.owner.contains(focus) && (!nested || nested.owner.contains(route.owner))) nested = route;
    }
    return nested ?? tab;
  }
  composition(active: boolean): void {
    if (active === this.composing) return;
    if (!active) this.imeGesture = false;
    this.composing = active;
    this.refresh();
  }
  refresh(): void {
    const target = this.composing ? undefined : this.target();
    if (this.tracking && this.tracking !== target) {
      const old = this.tracking;
      this.tracking = undefined;
      old.handle({kind:'BackCancel', progress:0, edge:this.edge});
      return this.refresh();
    }
    const enabled = this.composing || !!target, horizontal = target?.horizontal ?? false;
    if (enabled === this.enabled && horizontal === this.horizontal) return;
    this.enabled = enabled;
    this.horizontal = horizontal;
    this.publish(enabled, horizontal);
  }
  private edge: 'left' | 'right' = 'left';
  private imeGesture = false;
  dispatch(event: BackEvent): boolean {
    if (event.kind === 'BackInvoke' || event.kind === 'BackBegin') {
      if (this.composing) {
        if (event.kind === 'BackInvoke') this.cancelIme();
        else this.imeGesture = true;
        return true;
      }
      const target = this.target();
      if (!target) return false;
      if (event.kind === 'BackBegin') {
        this.edge = event.edge;
        this.tracking = target;
      }
      target.handle(event);
      return true;
    }
    const terminal = event.kind !== 'BackProgress';
    if (this.imeGesture) {
      if (terminal) this.imeGesture = false;
      if (event.kind === 'BackCommit' && this.composing) this.cancelIme();
      return true;
    }
    const route = this.tracking;
    if (!route) return false;
    if (terminal) this.tracking = undefined;
    route.handle(event);
    return true;
  }
}
