import { scopeRow } from '../signals/refresh.js';
import type { ExitMode } from './runtime.js';
import { effect, scope, Scope, signal, untracked, defer, batch } from '../signals/index.js';
import { bindingEffect, raise } from '../signals/core.js';
import { guard } from './callbacks.js';
import type { ReadonlySignal, Signal } from '../signals/index.js';
import type { ReadonlyTrackedArray } from '../signals/tracked.js';
import { RenderView, Place, Region, mount, ComponentView, createMarker } from './runtime.js';
import type { Child } from '../types.js';

type NarrowRender<T> = (item: ReadonlySignal<NonNullable<T>>) => Child;
type Branch<T> = Child | NarrowRender<T>;
export interface Conditional<T> {
  when: T | undefined | null | false;
  /** Remount on a truthy value change instead of updating the current branch's signal. */
  keyed?: boolean | undefined;
  exitMode?: ExitMode | undefined;
  children: Branch<T> | readonly [Branch<T>, Child];
}
interface ShowProps<T> extends Conditional<T> { onExited?: () => void }

/** `<Else>`: the last child of `<Show>` / `<Switch>`, shown while no branch holds. Anywhere else it throws when mounted. */
class ElseView extends RenderView {
  constructor(readonly props: { children?: Child }) { super(); }
  override mount<N>(_place: Place<N>): void { throw new Error('Else must be the last child of Show or Switch'); }
}
export function Else(props: { children?: Child }): Child { return new ElseView(props); }
/** The children without a trailing `<Else>`, and that `<Else>` (the compiler and the JSX runtime produce it as an ElseView). */
function withoutElse(children: unknown): { main: unknown; otherwise: ElseView | undefined } {
  if (!Array.isArray(children) || children.length === 0) return { main: children, otherwise: undefined };
  const last: unknown = children[children.length - 1];
  if (!(last instanceof ElseView)) return { main: children, otherwise: undefined };
  return { main: children.length === 2 ? children[0] : children.slice(0, -1), otherwise: last };
}
function selected<T>(p: Conditional<T>, item: ReadonlySignal<NonNullable<T>>): Child {
  const branch = withoutElse(p.children).main as Branch<T>;
  return typeof branch === 'function' ? branch(item) : branch;
}
class ShowView<T> extends RenderView {
  constructor(readonly props: ShowProps<T>) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner = Scope.current()!, region = new Region(place, owner, this.props.exitMode ?? 'sync');
    const fallbackKey = {}, childrenKey = {};
    let previous: unknown, showing = false;
    let current: Signal<NonNullable<T>> | undefined;
    effect(() => {
      const value = this.props.when;
      const key = !value ? fallbackKey : this.props.keyed ? value : childrenKey;
      // A leaving branch keeps its last truthy value. A revival reuses its original cell.
      if (value && key === childrenKey) {
        if (current) current.value = value as NonNullable<T>;
        else current = signal(value as NonNullable<T>);
      }
      if (previous === key) return;
      previous = key;
      // onExited reports the children branch leaving (not the fallback).
      region.onExited = showing ? () => guard(() => untracked(() => this.props.onExited?.()), owner) : undefined;
      showing = !!value;
      region.show(() => value
        ? selected(this.props, key === childrenKey ? current! : signal(value as NonNullable<T>))
        : withoutElse(this.props.children).otherwise?.props.children, key);
    });
  }
}
export const Show: <T>(props: ShowProps<T>) => Child = ((props: ShowProps<unknown>): Child => new ShowView(props)) as <T>(props: ShowProps<T>) => Child;
export type PresencePhase = 'closed' | 'starting' | 'open' | 'ending';
interface PresenceProps {
  present: boolean;
  exitMode?: ExitMode;
  children: Child | ((phase: ReadonlySignal<PresencePhase>) => Child);
  onExited?: () => void;
}
/** The phase lives outside the exiting scope, so a reversal keeps both the subtree and its signal. */
class PresenceView extends RenderView {
  constructor(readonly props: PresenceProps) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner = Scope.current()!, region = new Region(place, owner, this.props.exitMode ?? 'sync');
    const phase = signal<PresencePhase>('closed');
    let revision = 0;
    effect(() => {
      const present = this.props.present;
      const current = phase.peek();
      if (present === (current === 'starting' || current === 'open')) return;
      const version = ++revision;
      if (present) {
        phase.value = current === 'ending' ? 'open' : 'starting';
        region.show(() => {
          const children = this.props.children;
          place.renderer.afterInsert(() => place.host.requestFrame(() => {
            if (version === revision && place.renderer.alive) phase.value = 'open';
          }));
          return typeof children === 'function' ? children(phase) : children;
        }, true);
      } else {
        phase.value = 'ending';
        region.onExited = () => {
          if (version !== revision) return;
          phase.value = 'closed';
          guard(() => untracked(() => this.props.onExited?.()), owner);
        };
        region.clear();
      }
    });
    defer(() => { ++revision; });
  }
}
export function Presence(props: PresenceProps): Child { return new PresenceView(props); }

class MatchView extends RenderView {
  constructor(readonly props: Conditional<unknown>) { super(); }
  override mount<N>(_place: Place<N>): void { throw new Error('Match must be a direct child of Switch'); }
}
export const Match: <T>(props: Conditional<T>) => Child = ((props: Conditional<unknown>): Child => new MatchView(props)) as <T>(props: Conditional<T>) => Child;
function isComponentView(value: unknown): value is ComponentView<unknown> {
  return value instanceof ComponentView;
}
class SwitchView extends RenderView {
  constructor(readonly props: { exitMode?: ExitMode; children: Child }) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner = Scope.current()!, region = new Region(place, owner, this.props.exitMode ?? 'sync');
    let last: unknown = region, current: Signal<{}> | undefined;
    const children: unknown = this.props.children;
    const entries: readonly unknown[] = Array.isArray(children) ? children : [children];
    const matches: MatchView[] = [];
    let otherwise: Child;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      // Materialize descriptors once; only the when getters run reactively.
      const candidate = isComponentView(entry) ? untracked(() => entry.materialize()) : entry;
      if (candidate instanceof ElseView && i === entries.length - 1) { otherwise = candidate.props.children; continue; }
      if (!(candidate instanceof MatchView)) throw new Error('Switch accepts only Match children and a last Else');
      matches.push(candidate);
    }
    effect(() => {
      let chosen: MatchView | undefined, value: unknown;
      for (const candidate of matches) {
        value = candidate.props.when;
        if (value) { chosen = candidate; break; }
      }
      if (last === chosen) {
        if (!chosen) return;
        if (!chosen.props.keyed) { current!.value = value as {}; return; }
        if (current!.peek() === value) return;
      }
      last = chosen;
      current = chosen ? signal(value as {}) : undefined;
      region.show(() => chosen ? selected(chosen.props, current!) : otherwise);
    });
  }
}
export function Switch(props: { exitMode?: ExitMode; children: Child }): Child { return new SwitchView(props); }
/** For: `onExited(item)` runs when a removed row has fully left (exits finished, nodes removed). */
interface ForOptions<T, S extends T> {
  each: ReadonlyTrackedArray<T> | readonly T[] | undefined | null | false;
  where?: ((item: T) => item is S) | ((item: T) => boolean) | undefined;
  exitMode?: ExitMode;
  onExited?: (item: T) => void;
}
type PlainRows<T> = { children: (item: T, index: ReadonlySignal<number>) => Child };
type KeyedRows<T, S> = { by: (item: T) => unknown; children: (item: ReadonlySignal<S>, index: ReadonlySignal<number>) => Child };
type ForProps<T> = ForOptions<T, T> & (PlainRows<T> | KeyedRows<T, T>);
class Row<T,N> {
  readonly index: Signal<number>;
  readonly cell: Signal<T> | undefined;
  readonly start: N;
  readonly region: Region<N>;
  constructor(item: T, readonly key: unknown, readonly owner: Scope, readonly place: Place<N>, initialIndex: number, props: ForProps<T>) {
    scopeRow(owner, key);
    this.index = signal(initialIndex);
    this.start = createMarker(place.host); place.host.insert(place.parent,this.start,place.before);
    place.renderer.own(this.start);
    this.region = new Region(place,owner);
    if ('by' in props) {
      const cell = this.cell = signal(item);
      this.region.show(() => props.children(cell, this.index));
    } else this.region.show(() => props.children(item, this.index));
  }
  get item(): T {
    return this.cell ? this.cell.peek() : this.key as T;
  }
  move(before: N): void {
    let node: N | null = this.start;
    while (node !== null) {
      const next = this.place.host.next(node);
      this.place.host.insert(this.place.parent,node,before);
      if (node === this.region.end) break;
      node = next;
    }
  }
}
class ForView<T> extends RenderView {
  constructor(readonly props: ForProps<T>) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner = Scope.current()!, region = new Region(place,owner,this.props.exitMode ?? 'sync');
    let rows: Row<T,N>[] = [];
    const props = this.props;
    const key = (item: T): unknown => 'by' in props ? props.by(item) : item as unknown;
    const leaving = new Set<Row<T,N>>();
    /** The first leaving row with the same key that revives, in the order the rows started leaving. */
    const revived = (id: unknown): Row<T,N> | undefined => {
      if (leaving.size === 0) return undefined;
      for (const row of leaving) if (row.key === id && place.renderer.revive(row.owner)) return row;
      return undefined;
    };
    const retire = (row: Row<T,N>): Promise<void> => {
      leaving.add(row);
      return place.renderer.retire(row.owner, this.props.exitMode ?? 'sync', () => {
        leaving.delete(row);
        guard(() => untracked(() => this.props.onExited?.(row.item)), owner);
      });
    };
    const apply = (index: number, count: number, added: Iterable<T>, where?: (item: T) => boolean): void => {
      place.renderer.transaction(() => batch(() => {
        const removed = rows.slice(index,index+count), replacements: Row<T,N>[] = [];
        // What this change made or brought back, taken down again if a later row fails.
        const made: Scope[] = [], back: Row<T,N>[] = [];
        // Match duplicate keys in row order. NaN never matches by ===.
        const byKey = new Map<unknown, Row<T,N>[]>(), reused = new Set<Row<T,N>>();
        for (let i = removed.length - 1; i >= 0; i--) {
          const row = removed[i]!;
          if (row.key !== row.key) continue;
          const same = byKey.get(row.key);
          if (same) same.push(row); else byKey.set(row.key, [row]);
        }
        try {
        for (const item of added) {
          if (where && !where(item)) continue;
          const id = key(item);
          let row = byKey.get(id)?.pop();
          if (row) reused.add(row);
          else {
            row = revived(id);
            if (row) { leaving.delete(row); back.push(row); }
            else {
              const rowOwner = owner.run(() => scope());
              made.push(rowOwner);
              row = rowOwner.run(() => new Row(item, id, rowOwner, region.place, index + replacements.length, props));
            }
          }
          if (row.cell) row.cell.value = item;
          replacements.push(row);
        }
        } catch (error) {
          for (const rowOwner of made) rowOwner.dispose();
          back.forEach(retire);
          throw error;
        }
        for (const row of removed) if (!reused.has(row)) retire(row);
        const next = rows[index+count]?.start ?? region.end;
        // Move only the affected range, preserving all unaffected node identities.
        let before=next;
        for (let i=replacements.length-1;i>=0;i--) {
          const row=replacements[i]!;
          if (place.host.next(row.region.end)!==before) row.move(before);
          before=row.start;
        }
        rows.splice(index,count,...replacements);
        for(let i=index;i<rows.length;i++) rows[i]!.index.value=i;
      }));
    };
    let desired: T[] = [], waiting: Promise<void> | undefined, revision = 0, alive = true;
    defer(() => { alive = false; });
    const reconcile = (index:number, count:number, added:readonly T[]): void => {
      if (this.props.exitMode !== 'wait') { apply(index,count,added); return; }
      desired.splice(index,count,...added);
      const version = ++revision;
      // Claim occurrences by identity before waiting, so a returning row cancels its own exit.
      const unclaimed = new Map<unknown, number>();
      for (const item of desired) {
        const id = key(item);
        if (id === id) unclaimed.set(id, (unclaimed.get(id) ?? 0) + 1);
      }
      const kept: Row<T,N>[] = [], removed: Row<T,N>[] = [];
      for (const row of rows) {
        const left = unclaimed.get(row.key) ?? 0;
        if (left > 0) { unclaimed.set(row.key, left - 1); kept.push(row); }
        else removed.push(row);
      }
      rows = kept;
      for (const [id, count] of unclaimed) for (let i = 0; i < count; i++) {
        const prior = revived(id);
        if (!prior) break;
        leaving.delete(prior);
        rows.push(prior);
      }
      const waits = removed.map(retire);
      if (waiting) waits.push(waiting);
      const build = (): void => { if (alive && version === revision) { waiting = undefined; apply(0,rows.length,desired); } };
      if (waits.length) { waiting = Promise.allSettled(waits).then(() => {}); place.renderer.waitFor(waiting,()=>{if(alive)owner.run(()=>bindingEffect(build));}); }
      else build();
    };
    let first = true, filtered = false;
    let previous: ForProps<T>['each'] | undefined;
    let reconciledVersion: number | undefined;
    effect(() => {
      const source = this.props.each, where = this.props.where;
      if (where) {
        filtered = true;
        reconciledVersion = undefined;
        if (props.exitMode === 'wait') {
          desired.length = 0;
          if (source) for (const item of source) if (where(item)) desired.push(item);
          reconcile(0, 0, []);
        } else apply(0, rows.length, source || [], where);
        return;
      }
      const same = !filtered && !first && source === previous;
      filtered = false;
      first=false; previous=source;
      untracked(() => {
        if (!source || Array.isArray(source)) {
          reconciledVersion = undefined;
          if (!same) reconcile(0, props.exitMode === 'wait' ? desired.length : rows.length, source ? source as readonly T[] : []);
        } else {
          const tracked=source as ReadonlyTrackedArray<T>;
          const sub=tracked.subscribe((self,change)=>{
            // A rerun can drop a change still queued for the previous subscription: reconcile when the collection's
            // mutation version has moved ahead of what this For last reconciled.
            // A queued change is delivered outside any scope: its errors are For's, for the boundary around it.
            try {
              const currentVersion = self.version;
              if (change) {
                reconciledVersion = currentVersion;
                reconcile(change.index,change.removed.length,change.added);
              } else if (!same || currentVersion === undefined || currentVersion !== reconciledVersion) {
                reconciledVersion = currentVersion;
                reconcile(0,this.props.exitMode === 'wait' ? desired.length : rows.length,self.toArray());
              }
            } catch (error) { raise(owner, error); }
          });
          defer(()=>sub.unsubscribe());
        }
      });
    });
  }
}
// Check the required by prop first so TS contextually types keyed JSX callbacks as signals.
export function For<T, S extends T = T>(props: ForOptions<T, S> & KeyedRows<T, S>): Child;
export function For<T, S extends T = T>(props: ForOptions<T, S> & PlainRows<S>): Child;
export function For<T>(props: ForProps<T>): Child { return new ForView(props); }
class BoundaryView extends RenderView {
  constructor(readonly props: { fallback: (error:unknown,reset:()=>void)=>Child; children:Child }) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner=Scope.current()!, region=new Region(place,owner);
    const failure=signal<{error:unknown}|undefined>(undefined);
    const reset=():void=>{ failure.value=undefined; };
    effect(()=>{
      const failed=failure.value;
      region.show(()=>{
        if(failed) return this.props.fallback(failed.error,reset);
        const boundary=scope({onError:error=>{ failure.value={error}; }});
        boundary.renderOnly=true;
        try { boundary.run(()=>mount(this.props.children,region.place)); }
        catch(error) { failure.value={error}; }
        return undefined;
      });
    });
  }
}
export function ErrorBoundary(props: {fallback:(error:unknown,reset:()=>void)=>Child;children:Child}):Child { return new BoundaryView(props); }
