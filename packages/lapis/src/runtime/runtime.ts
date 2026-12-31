import { atCaller, onMount as onMountMacro } from '#macros';
import { styleTable } from '../generated/style-table.js';
import { bindStyle, bindScroll, isMotionValue } from '../motion/values.js';
import type { AnyMotionValue } from '../motion/values.js';
import type { CSSProperties, StyleProperty, StyleValue } from '../styling/style.js';
import { RenderRoot, provideRoot, findRoot } from '../window/window.js';
import type { RenderOptions } from '../window/window.js';
import { followLink } from '../interaction/link.js';
import type { Attachment } from './attachments.js';
import { beginExit, cancelExit, skipExits } from './attachments.js';
import type { Element, ScrollElement, Event, MouseEvent, PointerEvent, KeyboardEvent, InputEvent, CompositionEvent, ClipboardEvent, FocusEvent, WheelEvent } from '../dom/dom-types.js';
import { BindingSpec, COMMAND_EVENT_NAMES, EVENT_PROPS } from '../dom/command-ids.js';
import { attrId } from '../dom/attr-ids.js';
import { isLayeredA11yAttr, orderA11y, writeBaseA11y } from '../a11y/attach.js';
import type { InputFilter } from '../text-input/filters.js';
import { captureControls } from '../host/native/restore.js';
import { type RefreshTree, childPath } from '../signals/refresh.js';
import { invalidateComputeds } from '../signals/core.js';
import { batch, defer, effect, scope, Scope, signal, type Signal, untracked } from '../signals/index.js';
import { bindingEffect, own, readStatic } from '../signals/core.js';
import type { AriaRole, Child, Component, Ref } from '../types.js';
import type { ElementKind, MountHost } from '../host/protocol/contract.js';
import { classText } from '../styling/class.js';
import type { ImageSource } from '../graphics/assets.js';
import type { ClassValue } from '../styling/class.js';

const elementBindings = new WeakMap<Element, MountedNode<unknown>>();
export function isElementMounted(element: Element): boolean { return elementBindings.has(element); }
export function isElementConnected(element: Element): boolean {
  const binding = elementBindings.get(element);
  return binding !== undefined && binding.host.connected(binding.node);
}
export function getElementBinding(element: Element): MountedNode<unknown> {
  const binding = elementBindings.get(element);
  if (!binding) throw new Error('Element is not mounted');
  return binding;
}
/** Keep the page's scope and stable root alive across layout changes. */
export class RetainedSlot {
  constructor(private readonly page: Element) {}
  relocate(targetParent: Element, before: Element | null = null): void {
    const record = getElementBinding(this.page);
    const {host, node} = record;
    const target = getElementBinding(targetParent);
    const anchor = before === null ? null : getElementBinding(before);
    if (target.host !== host || (anchor && anchor.host !== host)) throw new Error('Cannot move across windows');
    if (record.group || target.group || anchor?.group || !host.connected(node) || !host.connected(target.node) || this.page.contains(targetParent)) throw new Error('Invalid retained move');
    if (target.kind !== 'view' && target.kind !== 'scroll') throw new Error('Expected a page container');
    if (anchor && !host.children(target.node).includes(anchor.node)) throw new Error('Invalid retained anchor');
    if (before === this.page) return;
    host.relocate(target.node, node, anchor?.node ?? null);
    record.parent = target.node;
    host.back.refresh();
  }
}

/** Register only while the stack has an entry to pop. Release on exit. */
export function bindBack(owner: Element, layer: import('../host/window/back.js').BackLayer,
                         handle: (event: import('../host/window/back.js').BackEvent) => void, horizontal = false): () => void {
  return bindSwitchedBack(owner, layer, handle, horizontal, true).off;
}
/** `bindBack` for a route that is turned off and on in place, keeping its turn in the chain. */
export function bindSwitchedBack(owner: Element, layer: import('../host/window/back.js').BackLayer,
                                 handle: (event: import('../host/window/back.js').BackEvent) => void, horizontal: boolean,
                                 on: boolean): { off: () => void; enable(on: boolean): void } {
  const {host} = getElementBinding(owner);
  const route = {owner, layer, horizontal, off: !on, handle: (event: import('../host/window/back.js').BackEvent): void => {
    if (host.context) host.context.event(() => handle(event));
    else handle(event);
  }};
  return { off: host.back.add(route), enable: (value: boolean): void => { route.off = !value; host.back.refresh(); } };
}

export abstract class RenderView { abstract mount<N>(place: Place<N>): void }
export type ExitMode = 'sync' | 'wait' | 'popLayout';
class MountedNode<N> {
  group: ExitGroup<N> | undefined;
  removed = false;
  identity = '';
  parent: N | undefined;
  kind: ElementKind | undefined;
  controlled = false;
  after: (() => void) | undefined;
  /** A holder of nodes that is itself in no tree (Suspense). */
  staging = false;
  constructor(readonly host: MountHost<N>, readonly node: N, readonly owner: Scope, readonly element: Element,
    /** Mount order: a subtree's records are handled in the order they were mounted. */
    readonly order: number, readonly bucket: OwnerBucket<N>) {}
}
/**
 * The records one scope owns directly, and the buckets of its descendant scopes that own records: `retire` / `discard`
 * of a scope visit only its subtree instead of every node of the app. A bucket lives while it or a descendant owns a record.
 */
class OwnerBucket<N> {
  rowVisible: Signal<boolean> | undefined;
  readonly records = new Set<MountedNode<N>>();
  readonly children = new Set<OwnerBucket<N>>();
  constructor(readonly owner: Scope, readonly parent: OwnerBucket<N> | undefined) {}
}
class ExitGroup<N> {
  promise: Promise<void> = Promise.resolve();
  phase: 'mounted' | 'ending' | 'settled' | 'finalizing' | 'retired' = 'ending';
  barrier: ExitGroup<N> | undefined;
  readonly descendants = new Set<ExitGroup<N>>();
  readonly ready: (() => void)[] = [];
  flushChildren(): void {
    for (const child of this.descendants) child.barrier = undefined;
    for (const remove of this.ready.splice(0)) remove();
  }
  release: () => void = () => {};
  constructor(readonly nodes: MountedNode<N>[], readonly owner: Scope) {}
}
/** What content does after its insertion, while it has no place yet. It leaves with the scope that asked for it. */
interface Staged { readonly scope: Scope; readonly commit: () => void; readonly forget: () => void }
type Waiting = Set<Staged>;
function wait(queue: Waiting, commit: () => void): void {
  const item: Staged = { scope: Scope.current()!, commit, forget: own(() => { queue.delete(item); }) };
  queue.add(item);
}
export class Renderer<N> {
  private depth = 0;
  private pending: (() => void)[] = [];
  private mounts: (() => void)[] = [];
  /** Every live record, in mount order (a Set: removal is O(1)). */
  private readonly nodes = new Set<MountedNode<N>>();
  private readonly buckets = new WeakMap<Scope, OwnerBucket<N>>();
  private mounted = 0;
  private exits: ExitGroup<N>[] = [];
  private stopped = false;
  private readonly builds = new Set<Promise<void>>();
  private readonly exitErrors: unknown[] = [];
  constructor(readonly host: MountHost<N>) {}
  /** A parked RecycleList row keeps its bindings, but has no image consumers. */
  rowVisible(owner: Scope, visible: boolean): void {
    const bucket = this.bucketOf(owner);
    if (bucket.rowVisible) bucket.rowVisible.value = visible;
    else bucket.rowVisible = signal(visible);
    // Parking and reuse can share a batch, so the binding may only observe true.
    if (!visible) {
      for (const record of this.subtree(owner)) {
        if (record.kind === 'image') this.host.imageSource(record.node, undefined);
      }
    }
  }
  transaction(fn: () => void): void {
    let failed: { error: unknown } | undefined;
    const commit = (commits: (() => void)[]): void => batch(() => {
      for (const one of commits) try { one(); } catch (error) { failed ??= { error }; }
    });
    this.depth++;
    try { fn(); }
    finally {
      this.depth--;
      if (this.depth === 0) {
        this.depth++;
        try {
          while (this.pending.length > 0 || this.mounts.length > 0) {
            if (this.pending.length > 0) {
              const pending = this.pending; this.pending = [];
              commit(pending);
            }
            if (this.mounts.length > 0 && this.pending.length === 0) {
              const mounts = this.mounts; this.mounts = [];
              commit(mounts);
            }
          }
        } finally {
          this.depth--;
        }
        if (failed) throw failed.error;
      }
    }
  }
  private readonly staged = new Map<Scope, Waiting>();
  private readonly stagedMounts = new Map<Scope, Waiting>();
  private readonly relocated = new Map<N, N>();
  parent(node: N): N { const next = this.relocated.get(node); return next === undefined ? node : this.parent(next); }
  relocate(from: N, to: N): void { this.relocated.set(from, to); }
  unrelocate(from: N): void { this.relocated.delete(from); }
  stage(owner: Scope, fn: () => void): () => void {
    const pending: Waiting = new Set(), mounts: Waiting = new Set();
    this.staged.set(owner, pending); this.stagedMounts.set(owner, mounts);
    const clear = (): void => { this.staged.delete(owner); this.stagedMounts.delete(owner); };
    const unregister = owner.run(() => own(clear));
    fn();
    return () => {
      unregister();
      clear();
      // Each in its own scope: a stage around this one has to let it go with its content too.
      for (const item of pending) { item.forget(); item.scope.run(() => this.afterInsert(item.commit)); }
      for (const item of mounts) { item.forget(); item.scope.run(() => this.afterMount(item.commit)); }
      pending.clear(); mounts.clear();
    };
  }
  isStaged(): boolean {
    for(let owner=Scope.current();owner;owner=owner.parent)if(this.staged.has(owner))return true;
    return false;
  }
  afterInsert(fn: () => void): void {
    for (let owner = Scope.current(); owner; owner = owner.parent) {
      const pending = this.staged.get(owner);
      if (pending) return wait(pending, fn);
    }
    this.pending.push(fn);
  }
  afterMount(fn: () => void): void {
    for (let owner = Scope.current(); owner; owner = owner.parent) {
      const pending = this.stagedMounts.get(owner);
      if (pending) return wait(pending, fn);
    }
    this.mounts.push(fn);
  }
  capture(): () => void {
    const restore = captureControls(this.host, [...this.nodes]);
    return () => restore([...this.nodes]);
  }
  own(node: N, staging = false): MountedNode<N> {
    const owner = Scope.current()!;
    const record = new MountedNode(this.host, node, owner, this.host.element(node), this.mounted++, this.bucketOf(owner));
    record.staging = staging;
    this.nodes.add(record); record.bucket.records.add(record);
    defer(() => { if (!record.group) this.remove(record); });
    return record;
  }
  /** The bucket of `owner`, made (with the missing ones up its scope chain) on its first record. */
  private bucketOf(owner: Scope): OwnerBucket<N> {
    const found = this.buckets.get(owner);
    if (found !== undefined) return found;
    const parent = owner.parent === undefined ? undefined : this.bucketOf(owner.parent);
    const bucket = new OwnerBucket<N>(owner, parent);
    this.buckets.set(owner, bucket);
    parent?.children.add(bucket);
    return bucket;
  }
  /** The live records owned by `owner` or a scope under it, in mount order. */
  private subtree(owner: Scope): MountedNode<N>[] {
    const out: MountedNode<N>[] = [], root = this.buckets.get(owner);
    if (root === undefined) return out;
    const stack: OwnerBucket<N>[] = [root];
    while (stack.length) {
      const bucket = stack.pop()!;
      for (const record of bucket.records) out.push(record);
      for (const child of bucket.children) stack.push(child);
    }
    out.sort((a, b) => a.order - b.order);
    return out;
  }
  private remove(record: MountedNode<N>, physical = true): void {
    if (record.removed) return;
    record.removed = true;
    this.host.back.remove(record.element);
    this.relocated.delete(record.node);
    elementBindings.delete(record.element); if (physical) this.host.remove(record.node); record.after?.();
    this.nodes.delete(record);
    let bucket: OwnerBucket<N> | undefined = record.bucket;
    bucket.records.delete(record);
    // drop the buckets left empty up the chain
    while (bucket !== undefined && bucket.records.size === 0 && bucket.children.size === 0) {
      this.buckets.delete(bucket.owner);
      bucket.parent?.children.delete(bucket);
      bucket = bucket.parent;
    }
  }
  revive(owner: Scope): boolean {
    const group = this.exits.find(g => g.owner === owner && g.phase === 'ending');
    if (!group || group.barrier || owner.disposed) return false;
    group.phase = 'mounted';
    group.flushChildren();
    for (const record of group.nodes) {
      if (record.group !== group) continue;
      record.group = undefined;
      this.host.cancelExit(record.node);
      cancelExit(record.element);
    }
    group.release();
    owner.resume();
    return true;
  }
  retire(owner: Scope, mode: ExitMode, onDone?: () => void): Promise<void> {
    const nodes = this.subtree(owner);
    const group = new ExitGroup(nodes, owner), waits: Promise<void>[] = [], children = new Set<Promise<void>>();
    owner.pause();
    const members = new Set(nodes.map(record => record.node));
    for (const record of nodes) {
      // taken away by a listener that heard of the exit of another
      if (record.removed) continue;
      if (record.group) {
        const child = record.group;
        if (!child.barrier) {
          group.descendants.add(child);
          child.barrier = group;
          children.add(child.promise);
        }
        continue;
      }
      record.group = group;
      const nested = record.parent !== undefined && members.has(record.parent);
      const hostWait = record.staging ? undefined : this.host.startExit(record.node, mode === 'popLayout' && nested ? 'sync' : mode);
      if (hostWait) waits.push(hostWait);
      beginExit(record.element, waits);
    }
    const finish = (): void => {
      if (group.barrier) { group.barrier.ready.push(finish); return; }
      group.flushChildren();
      const removing = nodes.filter(record => record.group === group && !record.removed);
      if (removing.length) this.host.removeBatch?.(removing.map(record => record.node));
      for (const record of removing.reverse()) this.remove(record, !this.host.removeBatch);
      group.phase = 'retired';
      onDone?.();
    };
    const finalize = (): void => {
      group.phase = 'finalizing';
      const cleanup = owner.disposeSync();
      if (cleanup) children.add(cleanup);
    };
    if (!waits.length) {
      finalize();
      if (!children.size) { finish(); return Promise.resolve(); }
    }
    this.exits.push(group);
    const cancelled = new Promise<void>(resolve => { group.release = resolve; });
    const settle = async (): Promise<void> => {
      const results = waits.length ? await Promise.allSettled(waits) : [];
      if (group.phase === 'mounted') return;
      if (group.phase === 'ending') { group.phase = 'settled'; finalize(); }
      if (children.size) results.push(...await Promise.allSettled(children));
      finish();
      const errors = [...new Set(results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason as unknown))];
      if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors,'Exit cleanup failed');
    };
    group.promise = Promise.race([cancelled, settle()]).catch(error => {
      this.exitErrors.push(error); throw error;
    }).finally(() => {
      const index = this.exits.indexOf(group);
      if (index >= 0) this.exits.splice(index,1);
    });
    group.promise.catch(() => {});
    return group.promise;
  }
  waitFor(wait: Promise<void>, build: () => void): void {
    const task = wait.then(build, build).catch(error => { this.exitErrors.push(error); }).finally(() => this.builds.delete(task));
    this.builds.add(task); task.catch(() => {});
  }
  /** Work still in flight: exits, delayed `wait` mounts, adopted cleanup and tracked async sources (Await). */
  inFlight(): Promise<unknown>[] { return [...this.exits.map(group => group.promise), ...this.builds]; }
  /** Let `settle()` wait for what an async source brings (Await), until the returned function says that nothing here wants it any more.
   *  An error that no `catch` and no ErrorBoundary took is reported, and fails `settle()` and the disposal. */
  track(work: Promise<void>): () => void {
    let release = (): void => {};
    const unwanted = new Promise<void>(resolve => { release = resolve; });
    const task: Promise<void> = Promise.race([work, unwanted]).catch(error => {
      this.exitErrors.push(error);
      console.error('lapis: nothing catches this error of an <Await>; give it a `catch` or put an <ErrorBoundary> around it', error);
    }).finally(() => this.builds.delete(task));
    this.builds.add(task);
    return release;
  }
  /** Throw (and clear) the cleanup failures collected so far. */
  takeErrors(): void {
    const errors = this.exitErrors.splice(0);
    if(errors.length)throw errors.length===1?errors[0]:new AggregateError(errors,'Exit cleanup failed');
  }
  /** Wait until nothing is in flight, then report collected failures. */
  async idle(): Promise<void> {
    while (this.exits.length || this.builds.size) await Promise.allSettled(this.inFlight());
    this.takeErrors();
  }
  /** Remove whatever `owner` still has on screen (nodes still exiting), without waiting for their exits. */
  discard(owner: Scope): void {
    for (const record of this.subtree(owner).reverse()) this.remove(record);
  }
  /** Track cleanup started outside a transition (refresh) so its failures surface like exit failures. */
  adopt(wait: Promise<void>): void {
    const task = wait.catch(error => { this.exitErrors.push(error); }).finally(() => this.builds.delete(task));
    this.builds.add(task);
  }
  blurFocus(owner?: Scope): void {
    const focused = this.host.focused();
    if (focused === null) return;
    // Portals and hoisted native roots can lie outside the mount target.
    for (const record of owner ? this.subtree(owner) : [...this.nodes]) {
      if (this.host.hasFocus(record.node)) { this.host.element(focused).blur(); return; }
    }
  }
  stop(): void { this.stopped = true; for (const node of [...this.nodes].reverse()) this.remove(node); }
  get alive(): boolean { return !this.stopped; }
}
export class Place<N> {
  readonly host: MountHost<N>;
  constructor(readonly renderer: Renderer<N>, private readonly container: N, readonly before: N | null) {
    this.host = renderer.host;
  }
  get parent(): N { return this.renderer.parent(this.container); }
}
function isComponent(value: unknown): value is ComponentView<unknown> {
  return value instanceof ComponentView;
}
export function mount<N>(child: Child, place: Place<N>): void {
  if (child instanceof RenderView) child.mount(place);
  else if (Array.isArray(child)) {
    const items = child as readonly Child[];
    const tree = Scope.current()?.tree;
    if (!tree) {
      for (const item of items) mount(item, place);
      return;
    }
    const seen = new Set<string>(), duplicates = new Set<string>();
    for (const item of items) {
      if (isComponent(item) && item.identity) {
        if (seen.has(item.identity)) duplicates.add(item.identity);
        seen.add(item.identity);
      }
    }
    for (const item of items) {
      if (isComponent(item) && item.identity && duplicates.has(item.identity)) {
        tree.ambiguous(item.identity);
        item.mount(place, true);
      } else mount(item, place);
    }
  }
  else if (typeof child === 'string' || typeof child === 'number') {
    const node = place.host.createText(String(child));
    place.host.insert(place.parent, node, place.before);
    place.renderer.own(node);
  }
}
export function createMarker<N>(host: MountHost<N>): N { return host.createMarker ? host.createMarker() : host.createText(''); }
export class Region<N> {
  readonly end: N;
  readonly place: Place<N>;
  private content: Scope | undefined;
  private key: unknown;
  private leaving = new Map<unknown, Scope>();
  /** Called (once) when the content cleared next has fully left; set by the owner before `show`. */
  onExited: (() => void) | undefined;
  constructor(readonly outer: Place<N>, readonly owner: Scope, readonly mode?: ExitMode) {
    this.end = createMarker(outer.host);
    outer.host.insert(outer.parent, this.end, outer.before);
    this.place = new Place(outer.renderer, outer.parent, this.end);
    outer.renderer.own(this.end);
    // Content is already a child of owner; disposing it here again duplicates async error collection.
    defer(() => { this.generation++; this.content = undefined; });
  }
  private generation = 0;
  private waiting: Promise<void> | undefined;
  private clearContent(): Promise<void> | undefined {
    const content = this.content; this.content = undefined;
    if (!content) return this.waiting;
    if (this.mode) {
      const done = this.onExited; this.onExited = undefined;
      const key = this.key;
      if (key !== undefined) this.leaving.set(key, content);
      const wait = this.outer.renderer.retire(content, this.mode, () => {
        if (this.leaving.get(key) === content) this.leaving.delete(key);
        done?.();
      });
      this.waiting = this.waiting ? Promise.allSettled([this.waiting,wait]).then(() => {}) : wait;
      this.waiting.catch(() => {});
      return this.waiting;
    }
    content.dispose(); return undefined;
  }
  clear(): Promise<void> | undefined {
    ++this.generation;
    return this.clearContent();
  }
  show(fn: () => Child, key?: unknown): void {
    const version = ++this.generation, wait = this.clearContent();
    this.key = key;
    const previous = this.leaving.get(key);
    if (previous && this.outer.renderer.revive(previous)) {
      this.leaving.delete(key);
      this.content = previous;
      return;
    }
    const build = (): void => {
      if (version !== this.generation || !this.outer.renderer.alive) return;
      this.outer.renderer.transaction(() => this.owner.run(() => {
        const content = scope(); this.content = content;
        content.run(() => mount(fn(), this.place));
      }));
    };
    if (this.mode === 'wait' && wait) this.outer.renderer.waitFor(wait,()=>{if(version===this.generation && this.outer.renderer.alive)this.owner.run(()=>bindingEffect(build));}); else build();
  }
}
export class ComponentView<P> extends RenderView {
  constructor(readonly component: Component<P>, readonly props: P, readonly identity?: string) { super(); }
  materialize(): Child { return this.component(this.props); }
  override mount<N>(place: Place<N>, ambiguous = false): void {
    const owner = scope();
    const tree = owner.tree;
    const path = !ambiguous && this.identity && owner.path !== undefined ? childPath(owner.path, this.identity) : undefined;
    owner.path = undefined;
    if (tree && path && tree.claim(path)) {
      owner.path = path;
      owner.run(() => defer(() => tree.release(path)));
    }
    owner.run(() => mount(this.component(this.props), place));
  }
}
export class ExpressionView extends RenderView {
  constructor(readonly read: () => Child) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner = Scope.current()!;
    const region = new Region(place, owner);
    let text: N | undefined;
    let previous: Child;
    effect(() => {
      const value = this.read();
      if (value === previous) return;
      previous = value;
      untracked(() => {
        if ((typeof value === 'string' || typeof value === 'number') && text !== undefined) {
          place.host.setText(text, String(value));
        } else {
          text = undefined;
          region.show(() => {
            if (typeof value === 'string' || typeof value === 'number') {
              const node = place.host.createText(String(value)); text = node;
              place.host.insert(place.parent, node, region.end);
              place.renderer.own(node);
              return undefined;
            }
            return value;
          });
        }
      });
    });
  }
}
export function expression(read: () => Child): RenderView { return new ExpressionView(read); }
/** The text a child shows now: strings, numbers, lists of them and reactive children; elements and components give none. */
export function childText(child: Child): string {
  if (typeof child === 'string') return child;
  if (typeof child === 'number') return String(child);
  if (child instanceof RenderView) return child instanceof ExpressionView ? childText(child.read()) : '';
  return Array.isArray(child) ? (child as readonly Child[]).map(childText).join('') : '';
}
/** A style property's position in the generated style table: ElementView writes an object's properties in this order. */
const styleIndex = new Map<string, number>();
const styleNames = Object.keys(styleTable) as StyleProperty[];
for (let i = 0; i < styleNames.length; i++) styleIndex.set(styleNames[i]!, i);
// A fixed attribute table avoids dynamic object reflection in the native subset.
export interface ElementProps {
  style?: CSSProperties | undefined;
  class?: ClassValue | undefined; id?: string | undefined;
  role?: AriaRole | undefined; tabIndex?: number | undefined; 'aria-label'?: string | undefined; 'aria-hidden'?: boolean | undefined;
  disabled?: boolean | undefined; autofocus?: boolean; src?: ImageSource | undefined; alt?: string; name?: string; size?: number; href?: string | undefined;
  value?: string; type?: string; placeholder?: string; readOnly?: boolean; maxLength?: number; rows?: number; horizontal?: boolean | undefined;
  // <Scroll scrollX={v}> / scrollY — the scroll offset bound two-way to a MotionValue
  scrollX?: AnyMotionValue | undefined; scrollY?: AnyMotionValue | undefined;
  // text editing: DOM names and structured input filters.
  defaultValue?: string; inputMode?: string; enterKeyHint?: string; autoComplete?: string; autoCapitalize?: string;
  autoCorrect?: boolean; spellCheck?: boolean; passwordRules?: string; filter?: readonly InputFilter[] | undefined;
  partAttributes?: readonly [string, () => string | number | boolean | undefined][];
  use?: Attachment<Element> | readonly Attachment<Element>[] | undefined; ref?: Ref<Element> | undefined; children?: Child | undefined; htmlAttributes?: readonly [string, () => string | number | boolean | undefined][];
  onClick?: (e: MouseEvent) => void; onPointerDown?: (e: PointerEvent) => void; onPointerMove?: (e: PointerEvent) => void; onPointerUp?: (e: PointerEvent) => void;
  onPointerEnter?: (e: PointerEvent) => void; onPointerLeave?: (e: PointerEvent) => void; onPointerCancel?: (e: PointerEvent) => void;
  onKeyDown?: (e: KeyboardEvent) => void; onKeyUp?: (e: KeyboardEvent) => void; onFocus?: (e: FocusEvent) => void; onBlur?: (e: FocusEvent) => void;
  onWheel?: (e: WheelEvent) => void; onInput?: (e: InputEvent) => void; onChange?: (e: Event) => void; onScroll?: (e: Event) => void; onLoad?: (e: Event) => void; onError?: (e: Event) => void;
  onBeforeInput?: (e: InputEvent) => void; onCompositionStart?: (e: CompositionEvent) => void; onCompositionUpdate?: (e: CompositionEvent) => void; onCompositionEnd?: (e: CompositionEvent) => void;
  onSelectionChange?: (e: Event) => void; onCopy?: (e: ClipboardEvent) => void; onCut?: (e: ClipboardEvent) => void; onPaste?: (e: ClipboardEvent) => void;
}
/** An attribute value as JSX and a11y() write it (aria-*: booleans are "true" / "false"; otherwise false removes it and true is ""). */
export function attributeText(name: string, v: string | number | boolean | undefined, aria: boolean = name.startsWith('aria-')): string | null {
  return v === undefined ? null : typeof v === 'boolean' && aria ? String(v) : v === false ? null : v === true ? '' : String(v);
}
function attribute<N>(place: Place<N>, node: N, name: string, read: () => string | number | boolean | undefined): void {
  const id = attrId(name), layered = isLayeredA11yAttr(id);
  let previous: string | null = null;
  bindingEffect(() => {
    const value = attributeText(name, read());
    if (value !== previous) {
      previous = value;
      if (layered) writeBaseA11y(place.host.element(node), id, value);
      else place.host.setAttribute(node, name, value);
    }
  });
}
/** One style property of a node: a MotionValue binds on the compositor, anything else is written when it changes (shared by
 *  ElementView and the host commands). Call inside the effect that reads the value. */
export function writeStyle<N>(place: Place<N>, node: N, property: StyleProperty, value: StyleValue | AnyMotionValue, last: { value: StyleValue | AnyMotionValue }): void {
  // MotionValue bound to a compositor property (native: the compositor writes the channel each frame; other hosts write the style after subscribing, without a component update)
  if(isMotionValue(value)){
    last.value=value;const host=place.host; // what follows a motion value is always written, also undefined: it leaves its last frame behind
    defer(bindStyle(property,value,v=>host.setStyleValue(node,property,v),(prop,vid)=>host.bindValue(node,prop,vid),
      (container,axis,input,output)=>host.scrollTimeline(node,property,container as N,axis,input,output)));
    return;
  }
  if(value===last.value)return;
  last.value=value;
  // ClipPath / clipRule (kind clip) have no style field: each host clips by its own clip attribute (native SetClip, Web clip-path)
  if(styleTable[property].kind==='clip'){place.host.setAttribute(node,property,value===undefined?null:String(value));return;}
  place.host.setStyleValue(node,property,value);
}
// The outer binding owns the current keys. Replacing the object disposes its getter and motion bindings.
export function bindStyles<N>(place: Place<N>, node: N, read: () => CSSProperties | undefined): void {
  const last = new Map<StyleProperty, { value: StyleValue | AnyMotionValue }>();
  bindingEffect(() => {
    const styles = read();
    if (styles) for (const key of Object.keys(styles)) if (!styleIndex.has(key)) throw new Error('Unsupported style property ' + key);
    untracked(() => {
      const keys = new Set(styles ? Object.keys(styles) as StyleProperty[] : []);
      for (const key of last.keys()) keys.add(key);
      for (const key of [...keys].sort((a,b) => styleIndex.get(a)! - styleIndex.get(b)!)) {
        const slot: { value: StyleValue | AnyMotionValue } = last.get(key) ?? { value: undefined };
        if (styles && Object.hasOwn(styles, key)) {
          last.set(key, slot);
          bindingEffect(() => writeStyle(place, node, key, styles[key], slot));
        } else {
          last.delete(key);
          writeStyle(place, node, key, undefined, slot);
        }
      }
    });
  });
}

const warnedEventProps = new Set<string>();
export function warnReactiveEventProp(prop: string): void {
  if (warnedEventProps.has(prop)) return;
  warnedEventProps.add(prop);
  console.warn(`[lapis] Event prop '${prop}' read a reactive signal during mount; event listeners are bound once at mount. Read signals inside the event callback instead.`);
}
export function resetEventPropWarnings(): void { warnedEventProps.clear(); }
/** Two-way binding of a scroll offset to a MotionValue (on the compositor natively; other hosts use scroll events). quiet: no onScroll, this container emits no scroll events. */
export function bindScrollAxis<N>(place: Place<N>, node: N, axis: number, value: unknown, quiet: boolean): void {
  if(value===undefined)return;
  if(!isMotionValue(value))throw new Error('lapis: scroll'+(axis===0?'X':'Y')+' takes a MotionValue');
  const host=place.host, el=host.element(node) as ScrollElement;
  defer(bindScroll(axis,value,{
    bind:(prop:number,vid:number,q:boolean):boolean=>host.bindScroll(node,prop,vid,q),
    read:():number=>axis===0?el.scrollLeft:el.scrollTop,
    write:(v:number):void=>{if(axis===0)el.scrollTo({left:v,behavior:'instant'});else el.scrollTo({top:v,behavior:'instant'});},
    listen:(fn:()=>void):(()=>void)=>{const h=(_e:Event):void=>fn();el.addEventListener('scroll',h);return ()=>el.removeEventListener('scroll',h);},
    max:():number=>host.scrollMax(node,axis),
    node:node as unknown,
  },quiet));
}
/**
 * The mount of one element node, shared by ElementView and the host commands (`hostElement`): ownership, the identity
 * used by refresh and controls restore, the element binding, gestures, a link's default action, children, insertion, ref, `use`
 * attachments and autofocus. Each step reads only what the caller hands it, so neither side needs a props object.
 */
export class ElementMount<N> {
  readonly owner: Scope;
  readonly node: N;
  private readonly record: MountedNode<N>;
  readonly element: Element;
  constructor(readonly place: Place<N>, node: N, readonly kind: ElementKind) {
    this.owner = Scope.current()!;
    this.node = node;
    this.record = place.renderer.own(node);
    this.record.parent = place.parent;
    this.record.kind = kind;
    this.element = this.record.element;
    elementBindings.set(this.element, this.record as MountedNode<unknown>);
  }
  bindImage(read: () => ImageSource | undefined): void {
    bindingEffect(() => {
      for (let b: OwnerBucket<N> | undefined = this.record.bucket; b; b = b.parent) {
        if (b.rowVisible && !b.rowVisible.value) return;
      }
      this.place.host.imageSource(this.node, read());
    });
  }
  identify(id: string | undefined, type: string | undefined, controlled: boolean): void {
    const owner = this.owner, record = this.record;
    if (id || owner.path) {
      record.identity = childPath(childPath(owner.path ?? '', this.kind), id ?? '');
      if (this.kind === 'input' || this.kind === 'textarea') {
        record.identity = childPath(record.identity, type ?? '');
        record.controlled = controlled;
      }
    }
  }
  /** A link's default action, after the click handlers registered on the same node. */
  linkAction(href: () => string | undefined, disabled: () => boolean | undefined): void {
    const host=this.place.host;
    host.listen(this.node,'click',e=>{const target=href();if(e.defaultPrevented||disabled()===true||!target)return;
      const service=host.context?.options.links;
      if(service){e.preventDefault();service.activate(target);}
      else if(host.context?.window.followsLinks !== false)followLink(host.context?.window.navigation,target);});
  }
  /** Children, insertion, then (after the insert commits) ref, `use` attachments and autofocus. */
  finish(children: Child, ref: Ref<Element> | undefined, use: () => Attachment<Element> | readonly Attachment<Element>[] | undefined, autofocus: () => boolean | undefined): void {
    const place=this.place, node=this.node, owner=this.owner, boundElement=this.element;
    mount(children, new Place(place.renderer, node, null));
    place.host.insert(place.parent, node, place.before);
    let alive = true;
    defer(() => { alive = false; });
    this.record.after = () => { if (ref !== undefined && typeof ref !== 'function' && ref.peek() === boundElement) ref.value = undefined; };
    place.renderer.afterInsert(() => {
      if (!alive) return;
      owner.run(() => {
        if (ref !== undefined) {
          const element = place.host.element(node);
          if (typeof ref === 'function') ref(element); else ref.value = element;
        }
        const active = new Map<Attachment<Element>, Scope>();
        // Incremental attachment reconciliation by function reference: surviving attachments keep their live Scope and gesture state.
        bindingEffect(() => {
          const value = use();
          untracked(() => {
            const list = value === undefined ? [] : typeof value === 'function' ? [value] : value, first = active.size === 0;
            const keep = new Set<Attachment<Element>>(list);
            for (const [fn, attached] of active) {
              if (!keep.has(fn)) {
                attached.dispose();
                active.delete(fn);
              }
            }
            owner.run(() => {
              const target = place.host.element(node);
              for (const attach of list) {
                if (active.has(attach)) continue;
                const attached = scope();
                active.set(attach, attached);
                attached.run(() => attach(target));
              }
              if (!first) orderA11y(target, list.map(attach => active.get(attach)!));
            });
          });
        });
      });
      if (autofocus()) place.host.element(node).focus();
    });
  }
}
export class ElementView extends RenderView {
  constructor(readonly kind: ElementKind, readonly props: ElementProps) { super(); }
  protected bindExtra<N>(_node:N,_place:Place<N>):void {}
  /** The kind created for this mount (a `<Path>` inside `<Svg>` becomes an SVG shape). */
  protected kindAt<N>(_place:Place<N>):ElementKind { return this.kind; }
  override mount<N>(place: Place<N>): void {
    const p = this.props;
    const m = new ElementMount(place, place.host.createElement(this.kindAt(place)), this.kind), node = m.node;
    m.identify(p.id, p.type, p.value !== undefined);
    // every binding is a bindingEffect, so a prop written as a plain value (no signal read) is set once and keeps no effect.
    bindStyles(place, node, () => p.style);
    for(let axis=0;axis<2;axis++){
      bindingEffect(()=>bindScrollAxis(place,node,axis,axis===0?p.scrollX:p.scrollY,p.onScroll===undefined));
    }
    for (const key of BindingSpec.attributes) {
      if (key === 'class') attribute(place, node, key, () => classText(p.class));
      else if (key === 'src') {
        if (this.kind === 'image') m.bindImage(() => p.src);
      } else if (key === 'filter') {
        if (this.kind === 'input' || this.kind === 'textarea') bindingEffect(() => place.host.setFilters(node, p.filter ?? []));
      } else if (key !== 'href' || this.kind === 'link') {
        attribute(place, node, key, () => {
          const value = p[key];
          return value !== undefined && (key === 'autoCorrect' || key === 'spellCheck') ? String(value) : value;
        });
      }
    }
    for (const id of BindingSpec.events) {
      const prop = EVENT_PROPS[id];
      const { value: handler, tracked } = readStatic(() => p[prop]);
      if (tracked) warnReactiveEventProp(prop);
      if (handler !== undefined) place.host.listen(node, COMMAND_EVENT_NAMES[id], handler as (e: Event) => void);
    }
    if(this.kind==='link')m.linkAction(()=>p.href,()=>p.disabled);
    this.bindExtra(node,place);
    // Web JSX and direct calls pass HTML attributes as props. Native JSX supplies htmlAttributes.
    for (const prop of Object.keys(p)) {
      if (prop.startsWith('data-')) {
        // The data-* namespace is open, unlike the finite AriaAttributeName set.
        attribute(place, node, prop, () => Reflect.get(p, prop) as string | number | boolean | undefined);
      }
    }
    for (const entry of p.partAttributes ?? []) attribute(place,node,entry[0],entry[1]);
    for (const entry of p.htmlAttributes ?? []) attribute(place,node,entry[0],entry[1]);
    m.finish(p.children, p.ref, () => p.use, () => p.autofocus);
  }
}
export interface App {
  /** Rebuild this root from its `render` fn (see `refresh()`); coalesced per microtask. */
  refresh(): void;
  /** Tear the tree down synchronously; exit animations do not play. Async cleanup continues in the background. */
  dispose(): void;
  [Symbol.dispose](): void;
  /** `dispose()`, then wait for async cleanup (`defer` returning a Promise) and exits already in flight; rejects with their failures. */
  [Symbol.asyncDispose](): Promise<void>;
}
/** Hooks a host adapter runs around a rebuild (native `rootNode` re-hoists its single child). */
export interface RebuildHooks { before?(): void; after?(): void }
const mountedApps = new Set<MountedApp>();
const dirtyApps = new Set<MountedApp>();
let refreshQueued = false;
// Installed only by the development prelude. Explicit refresh (including
// theme changes) still creates new component-local state.
let createTree: ((previous?: RefreshTree) => RefreshTree) | undefined;
export function installRefresh(factory: (previous?: RefreshTree) => RefreshTree): () => void {
  createTree = factory;
  return () => { for (const app of mountedApps) queueRebuild(app, true); };
}
function queueRebuild(app: MountedApp, preserve = false): void {
  // Calls of one microtask make one rebuild, which keeps local state if any of them asked to.
  app.preserve = preserve || (dirtyApps.has(app) && app.preserve);
  dirtyApps.add(app);
  if (refreshQueued) return;
  refreshQueued = true;
  void Promise.resolve().then(flushRebuilds);
}
function flushRebuilds(): void {
  refreshQueued = false;
  const apps = [...dirtyApps]; dirtyApps.clear();
  const errors: unknown[] = [];
  invalidateComputeds();
  for (const app of apps) { try { app.rebuild(); } catch (error) { errors.push(error); } }
  if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Refresh failed');
}
/**
 * Rebuild every mounted root of this isolate from its `render` fn: the component tree is disposed (no exit animations) and
 * the fn runs again. State outside the UI tree (module stores and signals, the window, navigation history, layer roots) stays.
 * Calls within one microtask coalesce into one rebuild. Language switches and dev hot reload use this entry.
 */
export function refresh(): void { for (const app of mountedApps) queueRebuild(app); }
/** Roots whose first render is running: what it sets for the whole app is for them too. */
const mounting = new Set<MountHost<unknown>>();
/** Internal: the hosts of every mounted root, and of those being mounted. */
export function mountedHosts(): MountHost<unknown>[] { return [...[...mountedApps].map(app => app.host), ...mounting]; }
/** Internal: what is set for the whole app (color scheme, language) is applied to each new root. */
const rootMounted: ((host: MountHost<unknown>) => void)[] = [];
export function onRootMount(fn: (host: MountHost<unknown>) => void): void { rootMounted.push(fn); }
class MountedApp implements App {
  private completion: Promise<void> | undefined;
  private draining = false;
  private drainingPreserve = false;
  preserve = false;
  hooks: RebuildHooks | undefined;
  constructor(readonly owner: Scope, public content: Scope, readonly host: MountHost<unknown>, readonly renderer: Renderer<unknown>, readonly build: (previous?: RefreshTree) => Scope) { mountedApps.add(this); }
  refresh(): void { if (this.renderer.alive) queueRebuild(this); }
  rebuild(): void {
    if (!this.renderer.alive) return;
    if (this.draining) {
      this.drainingPreserve = this.drainingPreserve && this.preserve;
      return;
    }
    this.drainingPreserve = this.preserve;
    const previous = this.preserve ? this.content.tree : undefined;
    previous?.seal?.();
    const restore = this.renderer.capture();
    const old = this.content;
    this.renderer.blurFocus(old);
    dirtyApps.delete(this); // A refresh requested by blur is covered by this build.
    if (!this.renderer.alive) return;
    this.hooks?.before?.();
    skipExits(old);
    const wait = old.disposeSync(true);
    this.renderer.discard(old);
    const remount = (): void => {
      this.draining = false;
      if (!this.renderer.alive) return;
      this.content = this.build(this.drainingPreserve ? previous : undefined);
      old.tree = undefined;
      this.hooks?.after?.();
      restore();
    };
    if (wait === undefined) remount();
    else {
      // Coalesce edits while asynchronous destructors still own resources.
      this.draining = true;
      // A destructor that failed still leaves the old tree gone: build the new one, then report.
      this.renderer.adopt(wait.then(remount, error => { remount(); throw error; }));
    }
  }
  dispose(): void {
    // Nobody waits for a sync dispose(): a cleanup that fails is reported here. asyncDispose hands it to its caller.
    if (this.tearDown()) this.completion!.catch(error => console.error(error));
  }
  private tearDown(): boolean {
    if (!mountedApps.delete(this)) return false; // A blur handler can call dispose() again.
    dirtyApps.delete(this);
    let complete: (cleanup: Promise<void>) => void = () => {};
    this.completion = new Promise<void>(resolve => { complete = resolve; });
    this.completion.catch(() => {});
    try { this.renderer.blurFocus(); }
    finally {
      skipExits(this.owner);
      try { complete(this.cleanup()); }
      finally { this.renderer.stop(); this.host.dispose(); }
    }
    return true;
  }
  private async cleanup(): Promise<void> {
    const results = await Promise.allSettled([this.owner[Symbol.asyncDispose](), this.renderer.idle()]);
    const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason as unknown);
    if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Dispose failed');
  }
  [Symbol.asyncDispose](): Promise<void> {
    try { this.tearDown(); }
    catch (error) {
      const failed = Promise.reject<void>(error);
      failed.catch(() => {});
      return failed;
    }
    return this.completion!;
  }
  [Symbol.dispose](): void { this.dispose(); }
}
/** Internal: let a host adapter keep its own bookkeeping across `refresh()`. */
export function onRebuild(app: App, hooks: RebuildHooks): void { if (app instanceof MountedApp) app.hooks = hooks; }
/**
 * Run `fn` once after the component's host nodes are inserted and all `ref` / `use` bindings in the mount transaction have committed.
 * Runs untracked inside the calling component's `Scope`, so `defer(...)` inside `onMount` registers unmount cleanup on that component.
 */
export function onMount(fn: () => void): void {
  if (atCaller) return onMountMacro(fn) as void;
  const owner = Scope.current();
  if (owner === undefined) throw new Error('onMount requires a component or render scope');
  const root = findRoot();
  if (root === undefined) throw new Error('onMount requires a render scope');
  (root.renderer as Renderer<unknown>).afterMount(() => {
    if (!owner.disposed) owner.run(() => untracked(fn));
  });
}

export function renderHost<N>(fn: () => Child, host: MountHost<N>, target: N, options: RenderOptions = {}): App {
  const renderer = new Renderer(host), owner = scope();
  const build = (previous?: RefreshTree): Scope => {
    const tree = createTree?.(previous);
    let content: Scope | undefined;
    try { renderer.transaction(() => owner.run(() => { content = scope(); content.tree = tree; content.path = ''; content.run(() => mount(fn(), new Place(renderer,target,null))); })); }
    catch (error) { content?.dispose(); throw error; }
    tree?.finish();
    return content!;
  };
  let content: Scope;
  try {
    host.context = new RenderRoot(host.createWindow(options), options, renderer);
    owner.run(() => provideRoot(host.context!));
    for (const apply of rootMounted) apply(host as MountHost<unknown>);
    mounting.add(host as MountHost<unknown>);
    content = build();
  }
  catch (error) { owner.dispose(); host.dispose(); throw error; }
  finally { mounting.delete(host as MountHost<unknown>); }
  return new MountedApp(owner,content,host as MountHost<unknown>,renderer as Renderer<unknown>,build);
}
