import { scopeRow } from '../signals/refresh.js';
import { batch, computed, defer, effect, scope, Scope, signal, untracked } from '../signals/index.js';
import { currentOwner, raise } from '../signals/core.js';
import { guard } from '../runtime/callbacks.js';
import type { ReadonlySignal, Signal } from '../signals/index.js';
import type { Child, Ref } from '../types.js';
import type { VirtualListElement, Element } from '../dom/dom-types.js';
import type { ReadonlyTrackedArray } from '../signals/tracked.js';
import type { CSSProperties } from '../styling/style.js';
import type { ClassValue } from '../styling/class.js';
import { RenderView, ElementView, Place, mount } from '../runtime/runtime.js';
import type { ElementProps } from '../runtime/runtime.js';
import { ResizeObserver } from '../runtime/resize.js';
import { skipExits } from '../runtime/attachments.js';
import { ListLayout, aligned, positive, sameKey } from './list-layout.js';
import type { ItemSize, ListBox, ListEntry, HeaderEntry } from './list-layout.js';

interface CommonListProps<T> {
  each: ReadonlyTrackedArray<T> | readonly T[];
  empty?: Child;
  by?: (item: T) => unknown;
  horizontal?: boolean;
  overscan?: number;
  onEndReached?: () => void;
  onStartReached?: () => void;
  endThreshold?: number;
  ref?: Ref<VirtualListElement>;
  /** 'end' keeps the end in view while it is; undefined lets go (a chat whose reader scrolled up). */
  anchor?: 'end' | undefined;
  group?: (item: T) => unknown;
  header?: (key: unknown) => Child;
  stickyHeaders?: boolean;
  columns?: number | ((width: number) => number);
  /** Masonry: each item goes to the shortest of this many lanes (headers span them all). Exclusive with columns. */
  lanes?: number | ((width: number) => number);
  id?: string;
  class?: ClassValue;
  style?: CSSProperties;
}
type Sizing<T> = { size: ItemSize<T>; estimateSize?: never } | { size?: never; estimateSize: ItemSize<T> };
export type VirtualListProps<T> = CommonListProps<T> & Sizing<T> & { children: (item: T, index: ReadonlySignal<number>) => Child };
export type RecycleListProps<T> = CommonListProps<T> & Sizing<T> & {
  itemType?: (item: T) => unknown;
  children: (item: ReadonlySignal<T>, index: ReadonlySignal<number>) => Child;
};
type Props<T> = VirtualListProps<T> | RecycleListProps<T>;
/** A row, or a group header: then `node` is the group's section and `inner` the (sticky) header it contains. */
interface Slot<T, N> {
  node: N; inner: N; owner: Scope; box: ListBox<T>; item: Signal<T>; index: Signal<number>; type: unknown;
  /** The position hint last given to the host's semantics. */
  hinted: string | undefined;
}
class ListContainer extends ElementView {
  constructor(props: ElementProps, readonly initialize: (element: Element) => void) { super('scroll', props); }
  protected override bindExtra<N>(node: N, place: Place<N>): void {
    let alive = true;
    defer(() => { alive = false; });
    place.renderer.afterInsert(() => { if (alive) this.initialize(place.host.element(node)); });
  }
}
class ListContainerProps<T> implements ElementProps {
  constructor(
    private readonly props: Props<T>,
    readonly onScroll: () => void,
    readonly ref: Ref<Element> | undefined,
  ) {}
  get id(): string | undefined { return this.props.id; }
  get class(): ClassValue | undefined { return this.props.class; }
  get style(): CSSProperties | undefined { return this.props.style; }
  get horizontal(): boolean | undefined { return this.props.horizontal; }
}
/** What the last completed `update` consumed of the props the layout effect tracks (raw values as read, callback answers at the
 *  width it used). The effect re-lays out only when one of them, or a size / group / item type answer, differs: a data splice or
 *  a container resize is laid out and drawn once, by its own update, not again by the effect that re-tracks the callbacks. */
class Consumed<T> {
  settled = false;
  by: ((item: T) => unknown) | undefined = undefined;
  size: ItemSize<T> | undefined = undefined; estimate: ItemSize<T> | undefined = undefined;
  horizontal: boolean | undefined = undefined; overscan: number | undefined = undefined; threshold: number | undefined = undefined;
  anchor: 'end' | undefined = undefined; sticky: boolean | undefined = undefined; header: ((key: unknown) => Child) | undefined = undefined;
  group: ((item: T) => unknown) | undefined = undefined;
  columns: number | ((width: number) => number) | undefined = undefined; columnsAnswer: number | undefined = undefined;
  lanes: number | ((width: number) => number) | undefined = undefined; lanesAnswer: number | undefined = undefined;
}
class ListView<T> extends RenderView {
  constructor(readonly props: Props<T>, readonly recycling: boolean) { super(); }
  override mount<N>(place: Place<N>): void {
    const props = this.props, owner = Scope.current()!, host = place.host, renderer = place.renderer;
    const model = new ListLayout<T>(), slots = new Map<ListEntry<T> | HeaderEntry, Slot<T, N>>();
    const pools = new Map<unknown, Slot<T, N>[]>(), observed = new Map<Element, Slot<T, N>>();
    let container: N | undefined, content: N | undefined, element: VirtualListElement | undefined;
    let width = 0, height = 0, offset = 0, viewport = 0, columns = 1, lanes = 0, horizontal = false;
    let overscan = 0, threshold = 0, initialized = false, alive = true, updating = false, again = false;
    let atStart = false, atEnd = false;
    /** The offset the last draw showed: a scroll event or scrollTo that lands on it has nothing new to draw. */
    let drawnOffset = NaN;
    let anchoring: 'end' | 'none' | undefined;
    const pending: (() => void)[] = [];
    /** Takes the source as it is now: what an update does after one that threw half way through the queued changes. */
    let whole = (): void => {}, broken = false;
    const revision = signal(0), used = new Consumed<T>();
    const key = (item: T): unknown => props.by ? props.by(item) : item as unknown;
    const itemType = (item: T): unknown => this.recycling ? (props as RecycleListProps<T>).itemType?.(item) : undefined;
    const maxOffset = (): number => Math.max(0, model.total - viewport);
    const writeOffset = (next: number): void => {
      offset = Math.max(0, Math.min(maxOffset(), next));
      const el = element!;
      if (horizontal ? el.scrollLeft !== offset || el.scrollTop !== 0 : el.scrollTop !== offset || el.scrollLeft !== 0) {
        el.scrollTo(horizontal ? { left: offset, top: 0, behavior: 'instant' } : { top: offset, left: 0, behavior: 'instant' });
      }
    };
    /** What is seen stays where it is, though rows above it became longer or shorter. `offset` may be behind a scroll that goes on,
     *  and the host adds the distance to where that is by then. */
    const moveOffset = (next: number): void => {
      if (host.shiftScroll === undefined) { writeOffset(next); return; }
      const by = next - offset;
      offset = Math.max(0, Math.min(maxOffset(), next));
      if (by !== 0) host.shiftScroll(container!, horizontal ? by : 0, horizontal ? 0 : by);
    };
    const dispose = (slot: Slot<T, N>, removed: boolean): void => {
      observer.unobserve(host.element(slot.inner)); observed.delete(host.element(slot.inner));
      if (removed && !this.recycling) renderer.retire(slot.owner, 'sync');
      else { skipExits(slot.owner); slot.owner.dispose(); }
    };
    const release = (slot: Slot<T, N>, removed: boolean): void => {
      slots.delete(slot.box.entry);
      if (this.recycling && !slot.box.header) {
        observer.unobserve(host.element(slot.inner)); observed.delete(host.element(slot.inner));
        renderer.rowVisible(slot.owner, false);
        host.detach(slot.node);
        const pool = pools.get(slot.type) ?? []; pool.push(slot); pools.set(slot.type, pool);
      } else dispose(slot, removed);
    };
    const position = (slot: Slot<T, N>, box: ListBox<T>): void => {
      const cross = box.header ? '100%' : 100 / columns + '%';
      const extent = !box.header && props.size !== undefined ? box.size : undefined;
      // Sticky headers: the header's section spans its whole group, and the header inside it is
      // position: sticky, so the host (Rust compositor / CSS) pins it and the next section pushes it off without
      // a scroll-driven TS update. The section is transparent to hits; only the header itself is hit.
      const sticky = box.header && !!props.stickyHeaders;
      host.setStyleValue(slot.node, 'position', 'absolute');
      host.setStyleValue(slot.node, 'top', horizontal ? (box.header ? 0 : box.lane * 100 / columns + '%') : box.offset);
      host.setStyleValue(slot.node, 'left', horizontal ? box.offset : (box.header ? 0 : box.lane * 100 / columns + '%'));
      host.setStyleValue(slot.node, horizontal ? 'height' : 'width', cross);
      host.setStyleValue(slot.node, horizontal ? 'width' : 'height', sticky ? model.groupExtent(box) : extent);
      host.setStyleValue(slot.node, 'zIndex', box.header ? 1 : 0);
      if (box.header) {
        host.setStyleValue(slot.node, 'display', 'flex');
        host.setStyleValue(slot.node, 'flexDirection', horizontal ? 'row' : 'column');
        host.setStyleValue(slot.inner, 'position', sticky ? 'sticky' : undefined);
        host.setStyleValue(slot.inner, horizontal ? 'top' : 'left', undefined);
        host.setStyleValue(slot.inner, horizontal ? 'left' : 'top', sticky ? 0 : undefined);
        host.setHitThrough(slot.node, sticky); host.setHitThrough(slot.inner, false); // CSS pointer-events inherits
      }
    };
    const create = (box: ListBox<T>): Slot<T, N> => {
      const entry = box.entry as ListEntry<T>, type = box.header ? undefined : itemType(entry.item);
      let slot = !box.header && this.recycling ? pools.get(type)?.pop() : undefined;
      if (slot) {
        slot.box = box;
        batch(() => { slot!.item.value = entry.item; slot!.index.value = box.index; renderer.rowVisible(slot!.owner, true); });
        host.insert(content!, slot.node, null);
      } else {
        const rowOwner = scope();
        if (this.recycling) skipExits(rowOwner);
        if (this.recycling && !box.header) renderer.rowVisible(rowOwner, true);
        if (!box.header) scopeRow(rowOwner, entry.key);
        try { slot = rowOwner.run(() => {
          const node = host.createElement('view'), item = signal(entry.item), index = signal(box.index);
          renderer.own(node); host.insert(content!, node, null);
          let inner = node;
          if (box.header) { inner = host.createElement('view'); renderer.own(inner); host.insert(node, inner, null); }
          const child = box.header ? props.header!((box.entry as HeaderEntry).key) : this.recycling
            ? (props as RecycleListProps<T>).children(item, index)
            : (props as VirtualListProps<T>).children(entry.item, index);
          mount(child, new Place(renderer, inner, null));
          // hinted is in the literal: a static object shape cannot gain it later (native semantic hints)
          return { node, inner, owner: rowOwner, box, item, index, type, hinted: undefined };
        }); } catch (error) { rowOwner.dispose(); throw error; }
      }
      slots.set(box.entry, slot); observed.set(host.element(slot.inner), slot);
      if (box.header || props.size === undefined) observer.observe(host.element(slot.inner));
      return slot;
    };
    // Only the window's rows are mounted: rows with a list item role get aria-posinset / aria-setsize of the data through semantic
    // hints, which the semantics read and the Web DOM never sees.
    const hint = (slot: Slot<T, N>, box: ListBox<T>): void => {
      if (host.setSemanticHint === undefined) return;
      const key = box.header ? '' : String(box.index + 1) + '/' + String(model.entries.length);
      if (slot.hinted === key) return;
      slot.hinted = key;
      host.setSemanticHint(slot.node, 'aria-posinset', box.header ? null : String(box.index + 1));
      host.setSemanticHint(slot.node, 'aria-setsize', box.header ? null : String(model.entries.length));
    };
    // A mounted row must be the one its entry maps to and (recycled, unfocused) show that entry's data: a reused key or a
    // pooled slot that kept old data is a reconciliation bug, never something to paint.
    const stale = (): void => {
      for (const [entry, slot] of slots) {
        if (slot.box.entry !== entry) throw new Error('lapis list: a row is mapped to another entry');
        if (this.recycling && !slot.box.header && model.boxes.has(entry) && !host.hasFocus(slot.node) && !sameKey(slot.item.peek(), (entry as ListEntry<T>).item)) throw new Error('lapis list: a recycled row shows stale data');
      }
    };
    // To the row now at that place, else the one before it, else the list: not to the start of the window, as `body` would be.
    const moveFocus = (at: number): void => {
      const entry = model.entries[at] ?? model.entries[model.entries.length - 1];
      const slot = entry === undefined ? undefined : slots.get(entry);
      const to = slot === undefined ? undefined : host.tabOrder(slot.node)[0];
      if (to !== undefined) { host.element(to).focus({ focusVisible: true }); return; }
      host.setAttribute(container!, 'tabIndex', '-1');
      element!.focus({ focusVisible: true });
    };
    const draw = (): void => {
      const visible = model.window(offset, viewport, overscan);
      // The current group's header stays mounted while any of its group is visible; the host keeps it pinned.
      const stickyHeaders = props.stickyHeaders;
      used.sticky = stickyHeaders;
      const sticky = stickyHeaders ? model.sticky(offset) : undefined;
      if (sticky && !visible.some(box => box.entry === sticky.entry)) visible.push(model.box(sticky.entry)!);
      visible.sort((a, b) => a.offset - b.offset || Number(b.header) - Number(a.header) || a.lane - b.lane);
      const wanted = new Set(visible.map(box => box.entry));
      // A removed row does not stay for its focus. `lost`: where it was, when the keyboard had put the focus there.
      let lost = -1;
      for (const slot of slots.values()) {
        const box = model.box(slot.box.entry), entry = slot.box.entry as ListEntry<T>;
        const changed = !slot.box.header && !(this.recycling ? sameKey(slot.type, itemType(entry.item)) : sameKey(slot.item.peek(), entry.item));
        if (!box && host.hasFocus(slot.node)) {
          if (host.focusShown()) lost = slot.box.index;
          host.element(host.focused()!).blur();
        }
        if (!box || ((!wanted.has(slot.box.entry) || changed) && !host.hasFocus(slot.node))) release(slot, !box || changed);
      }
      for (const box of visible) {
        const slot = slots.get(box.entry) ?? create(box);
        slot.box = box;
        batch(() => {
          slot.index.value = box.index;
          if (this.recycling && !box.header && !host.hasFocus(slot.node)) {
            const item = (box.entry as ListEntry<T>).item;
            // Even an unchanged physical size must refresh an invalidated measurement on new data.
            if (!sameKey(slot.item.peek(), item)) observer.unobserve(host.element(slot.inner));
            slot.item.value = item;
          }
        });
        if (box.header || props.size === undefined) observer.observe(host.element(slot.inner)); else observer.unobserve(host.element(slot.inner));
        position(slot, box); hint(slot, box);
      }
      // Pinned rows follow data moves too, even when outside the window.
      for (const slot of slots.values()) if (!wanted.has(slot.box.entry)) {
        const box = model.box(slot.box.entry);
        slot.index.value = box?.index ?? -1;
        if (box) { slot.box = box; position(slot, box); hint(slot, box); }
      }
      // Keep DOM/tab order in data order; detached pool slots are not in this map.
      const ordered = [...slots.values()].sort((a, b) => a.box.offset - b.box.offset || Number(b.box.header) - Number(a.box.header) || a.box.lane - b.box.lane);
      let before: N | null = null;
      for (let i = ordered.length - 1; i >= 0; i--) { const node = ordered[i]!.node; if (host.next(node) !== before && !host.hasFocus(node)) host.insert(content!, node, before); before = node; }
      stale();
      if (lost >= 0) moveFocus(lost);
      drawnOffset = offset;
      const start = offset <= threshold, end = maxOffset() - offset <= threshold;
      const notifyStart = start && !atStart, notifyEnd = end && !atEnd;
      atStart = start; atEnd = end;
      if (notifyStart) guard(() => props.onStartReached?.(), owner);
      if (notifyEnd) guard(() => props.onEndReached?.(), owner);
    };
    const update = (change?: () => void): void => {
      if (!alive || owner.disposed) return;
      if (updating) { if (change) pending.push(change); again = true; return; }
      updating = true;
      used.settled = false;
      try {
        renderer.transaction(() => owner.run(() => {
          const anchors = model.anchor(offset), bottom = initialized && maxOffset() - offset <= 1;
          const changes = pending.splice(0);
          try {
            if (broken) { broken = false; whole(); }
            else { for (const queued of changes) queued(); change?.(); }
          } catch (error) { broken = true; throw error; }
          const size = props.size, estimate = props.estimateSize;
          used.size = size; used.estimate = estimate;
          if ((size === undefined) === (estimate === undefined)) throw new TypeError('Provide exactly one of size or estimateSize');
          if (typeof size === 'number') positive(size, 'size');
          if (typeof estimate === 'number') positive(estimate, 'estimateSize');
          const horizontalProp = props.horizontal, nextHorizontal = horizontalProp ?? false;
          used.horizontal = horizontalProp;
          if (nextHorizontal !== horizontal) {
            model.clearMeasurements();
            for (const target of observed.keys()) observer.unobserve(target);
          }
          const turned = nextHorizontal !== horizontal;
          horizontal = nextHorizontal; viewport = horizontal ? width : height;
          const columnsProp = props.columns, lanesProp = props.lanes;
          used.columns = columnsProp; used.lanes = lanesProp; used.columnsAnswer = undefined; used.lanesAnswer = undefined;
          if (columnsProp !== undefined && lanesProp !== undefined) throw new TypeError('Provide columns or lanes, not both');
          if (lanesProp === undefined) lanes = 0;
          else { const answer = typeof lanesProp === 'function' ? lanesProp(width) : lanesProp; used.lanesAnswer = answer; lanes = positive(answer, 'lanes'); }
          if (lanes > 0) columns = lanes;
          else { const answer = typeof columnsProp === 'function' ? columnsProp(width) : columnsProp ?? 1; used.columnsAnswer = answer; columns = positive(answer, 'columns'); }
          if (!Number.isInteger(columns)) throw new RangeError(lanes > 0 ? 'lanes must be an integer' : 'columns must be an integer');
          const overscanProp = props.overscan, thresholdProp = props.endThreshold;
          used.overscan = overscanProp; used.threshold = thresholdProp;
          overscan = overscanProp ?? 0; threshold = thresholdProp ?? 0;
          if (!Number.isFinite(overscan) || overscan < 0 || !Number.isFinite(threshold) || threshold < 0) throw new RangeError('overscan and endThreshold must be finite and nonnegative');
          const group = props.group, header = props.header;
          used.by = props.by; used.group = group; used.header = header;
          model.layout({ size, estimateSize: estimate, columns: lanes > 0 ? 1 : columns, lanes: lanes > 0 ? lanes : undefined, group, headers: !!group && !!header });
          host.setStyleValue(content!, 'height', horizontal ? '100%' : model.total);
          host.setStyleValue(content!, 'width', horizontal ? model.total : '100%');
          // Rows are anchored here in TS; with anchor="end" the native host also pins the end in the same layout
          // (Rust overflow-anchor: end), so appended rows never show a frame off the bottom. The Web host keeps
          // browser anchoring off for lists and relies on this TS path.
          const anchor = props.anchor, anchorMode = anchor === 'end' ? 'end' : 'none';
          used.anchor = anchor;
          if (anchorMode !== anchoring) { anchoring = anchorMode; host.setStyleValue(container!, 'overflowAnchor', anchorMode); }
          // As a browser does, a list scrolled to its very start anchors nothing: rows inserted there are seen. An end-anchored
          // list keeps its place, for history loaded above.
          const kept = model.restore(anchors, offset);
          const pinned = anchor === 'end' && (!initialized || bottom);
          const to = pinned ? maxOffset() : offset === 0 && anchor !== 'end' ? 0 : kept;
          if (pinned || !initialized || turned) writeOffset(to); else moveOffset(to);
          initialized = true; draw();
          used.settled = true;
        }));
      } finally { updating = false; }
      if (again) { again = false; update(); }
    };
    const refresh = (): void => {
      if (!alive || owner.disposed) return;
      if (updating) { again = true; return; }
      updating = true;
      try { renderer.transaction(() => owner.run(draw)); } finally { updating = false; }
      if (again) { again = false; update(); }
    };
    const observer = new ResizeObserver(entries => {
      // Responsive callbacks may switch their reactive dependencies at this width: re-track them once the resize is laid out
      // (a change deferred into a later update, while another one runs, re-tracks from inside it as before).
      let inline = true, resized = false;
      update(() => {
        for (const entry of entries) {
          if (entry.target === element) {
            const changed = width !== entry.contentRect.width || height !== entry.contentRect.height;
            width = entry.contentRect.width; height = entry.contentRect.height;
            if (changed) { if (inline) resized = true; else revision.value++; }
          }
          else {
            const slot = observed.get(entry.target);
            const size = horizontal ? entry.contentRect.width : entry.contentRect.height;
            if (slot && size > 0) model.measure(slot.box.entry, size);
          }
        }
      });
      inline = false;
      if (resized) revision.value++;
    });
    const scroll = (): void => {
      if (updating) return;
      const el = element!;
      offset = Math.max(0, Math.min(maxOffset(), horizontal ? el.scrollLeft : el.scrollTop));
      if (offset !== drawnOffset) refresh();
    };
    // ElementView supplies normal style/class/id bindings and keeps the actual host element as ref.
    new ListContainer(new ListContainerProps(props, scroll, props.ref as Ref<Element> | undefined), value => {
        const el = value as VirtualListElement, target = host.target(value);
        element = el; container = target;
        el.scrollToIndex = (index, options): void => {
          if (!alive || !Number.isInteger(index) || index < 0 || index >= model.entries.length) return;
          const box = model.box(model.entries[index]!)!;
          // A host that reports the scroll synchronously has drawn it already.
          writeOffset(aligned(box.offset, box.extent, viewport, offset, options?.align ?? 'start'));
          if (offset !== drawnOffset) refresh();
        };
        el.scrollToKey = (id, options): void => { el.scrollToIndex(model.entries.findIndex(entry => sameKey(entry.key, id)), options); };
        host.setAttribute(target, 'data-lapis-list', '');
        owner.run(() => {
          const body = host.createElement('view'); content = body; renderer.own(body); host.insert(target, body, null);
          host.setStyleValue(body, 'position', 'relative');
          const rect = host.measure(target); width = rect.width; height = rect.height;
          defer(host.watchFocus(refresh));
          effect(() => {
            const source = props.each;
            untracked(() => {
              if (Array.isArray(source)) { whole = () => model.splice(0, model.entries.length, source as readonly T[], key); update(whole); revision.value++; }
              else {
                const sub = (source as ReadonlyTrackedArray<T>).subscribe((self, change) => {
                  // A queued change is delivered outside any scope: its errors are the list's, for the boundary around it.
                  try {
                    whole = () => model.splice(0, model.entries.length, self.toArray(), key);
                    update(change ? () => model.splice(change.index, change.removed.length, change.added, key) : whole);
                    revision.value++;
                  } catch (error) { raise(owner, error); }
                });
                defer(() => sub.unsubscribe());
              }
            });
          });
          if ('empty' in props) {
            const empty = computed(() => (revision.value, model.entries.length === 0));
            effect(() => { if (empty.value) mount(props.empty, new Place(renderer, target, null)); });
          }
          effect(() => {
            void revision.value;
            // Track layout option getters and callbacks that read responsive data.
            const size = props.size, estimate = props.estimateSize;
            const horizontal = props.horizontal, overscan = props.overscan, threshold = props.endThreshold, anchor = props.anchor;
            const stickyHeaders = props.stickyHeaders, header = props.header;
            const count = props.columns, countAnswer = typeof count === 'function' ? count(width) : undefined;
            const lanes = props.lanes, lanesAnswer = typeof lanes === 'function' ? lanes(width) : undefined;
            // Re-track every callback over the current entries, and keep their answers: after a data splice they equal what
            // the splice's own layout used, so that layout stands; a changed answer (a signal a callback reads) re-lays out.
            const source = size ?? estimate, group = props.group, by = props.by, entries = model.entries.length;
            let same = model.inputsReady(group !== undefined), types = true, keysMatch = true;
            for (let i = 0; i < entries; i++) {
              const entry = model.entries[i]!, item = entry.item;
              const nextKey = by ? by(item) : item as unknown;
              if (keysMatch && !sameKey(entry.key, nextKey)) keysMatch = false;
              let value = NaN;
              if (typeof size === 'function') { const answer = size(item, i); if (source === size) value = answer; }
              if (typeof estimate === 'function') { const answer = estimate(item, i); if (source === estimate) value = answer; }
              const key = group?.(item);
              const type = itemType(item);
              if (same) same = model.inputMatches(i, value, key);
              // A mounted recycled row whose item type changed is released by the next draw.
              if (this.recycling && types) { const slot = slots.get(entry); if (slot !== undefined && !slot.box.header && !sameKey(slot.type, type)) types = false; }
            }
            // Everything the last update consumed is unchanged: it already laid out and drew this state.
            const current = same && types && keysMatch && by === used.by && used.settled && pending.length === 0 && size === used.size && estimate === used.estimate
              && horizontal === used.horizontal && overscan === used.overscan && threshold === used.threshold && anchor === used.anchor
              && stickyHeaders === used.sticky && header === used.header && group === used.group
              && count === used.columns && (typeof count !== 'function' || used.lanesAnswer !== undefined || countAnswer === used.columnsAnswer)
              && lanes === used.lanes && (typeof lanes !== 'function' || lanesAnswer === used.lanesAnswer);
            untracked(() => { if (!same) model.invalidate(); if (!current) update(!keysMatch ? whole : undefined); });
          });
          observer.observe(el);
        });
    }).mount(place);
    defer(() => { alive = false; observer.disconnect(); });
  }
}
export const VirtualList: <T>(props: VirtualListProps<T>) => Child = ((props: VirtualListProps<unknown>): Child => new ListView(props, false)) as <T>(props: VirtualListProps<T>) => Child;
export const RecycleList: <T>(props: RecycleListProps<T>) => Child = ((props: RecycleListProps<unknown>): Child => new ListView(props, true)) as <T>(props: RecycleListProps<T>) => Child;
