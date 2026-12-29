/** Navigation: the platform history (`window.navigation`), the app-held entry list, and NavigationStack display. */
import { scopeRow } from '../signals/refresh.js';
import { signal, computed, effect, untracked, scope, Scope, defer } from '../signals/index.js';
import type { ReadonlySignal, Signal } from '../signals/index.js';
import { RenderView, Place, Region, mount, createMarker, expression } from '../runtime/runtime.js';
import { currentRoot } from './window.js';
import { a11y } from '../a11y/attach.js';
import type { WindowState } from './window.js';
import { View } from '../dom/elements.js';
import type { Child } from '../types.js';
import type { Element, Navigation, NavigateEvent, NavigationResult } from '../dom/dom-types.js';
export { MemoryNavigation } from './window-navigation.js';
export type { Navigation, NavigationHistoryEntry, NavigateEvent, NavigationDestination, NavigationResult, NavigationType } from '../dom/dom-types.js';

// ───────── app-held entry list bound to the window history ─────────

export interface EntryCodec<E> { encode(entries: readonly E[]): string; decode(url: string): E[] }
export interface EntriesOptions<E> { initial: readonly E[]; url?: EntryCodec<E> }
class HistoryState { list: NavigationEntries<unknown> | undefined; readonly snapshots = new Map<string, readonly unknown[]>() }
const histories = new WeakMap<WindowState, HistoryState>();
const ownNavigation = {};
/** Read-only reactive list (Iterable) plus push / back / replace / reset, two-way bound to the window's navigation. */
export class NavigationEntries<E> implements Iterable<E> {
  private readonly items: Signal<readonly E[]>;
  private pending: readonly E[] | undefined;
  private readonly navigation: Navigation;
  private readonly state: HistoryState;
  private readonly onChange: () => void;
  private readonly onNavigate: (event: NavigateEvent) => void;
  constructor(window: WindowState, private readonly options: EntriesOptions<E>) {
    let state = histories.get(window); if (!state) { state = new HistoryState(); histories.set(window, state); }
    if (state.list) throw new Error('A window has at most one history-bound NavigationStack.entries list');
    this.state = state; this.navigation = window.navigation();
    const current = this.navigation.currentEntry;
    // Back in this window: the snapshot of the entry; after a reload or deep link: url.decode; otherwise initial.
    const stored = current ? state.snapshots.get(current.key) as readonly E[] | undefined : undefined;
    const decoded = stored === undefined && current?.url && options.url ? options.url.decode(current.url) : undefined;
    this.items = signal(stored ?? (decoded && decoded.length ? decoded : options.initial.slice()));
    if (current) state.snapshots.set(current.key, this.items.peek());
    this.onNavigate = event => {
      if (event.canIntercept && (event.info === ownNavigation || (event.destination.key !== null && this.state.snapshots.has(event.destination.key)))) event.intercept();
    };
    this.onChange = () => {
      const entry = this.navigation.currentEntry; if (!entry) return;
      const pending = this.pending; this.pending = undefined;
      const known = this.state.snapshots.get(entry.key) as readonly E[] | undefined;
      const next = pending ?? known ?? (entry.url && this.options.url ? this.options.url.decode(entry.url) : this.items.peek());
      this.state.snapshots.set(entry.key, next); this.items.value = next;
      // A snapshot lives as long as its history entry.
      const live = new Set(this.navigation.entries().map(one => one.key));
      for (const key of this.state.snapshots.keys()) if (!live.has(key)) this.state.snapshots.delete(key);
    };
    this.navigation.addEventListener('navigate', this.onNavigate);
    this.navigation.addEventListener('currententrychange', this.onChange);
    state.list = this as NavigationEntries<unknown>;
  }
  get length(): number { return this.items.value.length; }
  at(index: number): E | undefined { return this.items.value.at(index); }
  [Symbol.iterator](): Iterator<E> { return this.items.value[Symbol.iterator](); }
  private go(next: readonly E[], history: 'push' | 'replace'): NavigationResult {
    this.pending = next;
    const url = this.options.url ? this.options.url.encode(next) : this.navigation.currentEntry?.url ?? '/';
    const result = this.navigation.navigate(url, { history, info: ownNavigation });
    // A canceled navigation leaves the list as it was.
    if (this.pending === next) this.pending = undefined;
    return result;
  }
  push(entry: E): NavigationResult { return this.go([...this.items.peek(), entry], 'push'); }
  replace(entry: E): NavigationResult { const items = this.items.peek(); return this.go([...items.slice(0, -1), entry], 'replace'); }
  reset(entries: readonly E[]): NavigationResult { return this.go(entries.slice(), 'replace'); }
  /** Traverses back when the previous history entry belongs to this list; otherwise pops by replacing the current entry. */
  back(): NavigationResult | undefined {
    const items = this.items.peek(), history = this.navigation.entries(), current = this.navigation.currentEntry;
    const previous = current ? history[current.index - 1] : undefined;
    if (previous && this.state.snapshots.has(previous.key)) return this.navigation.back();
    return items.length > 1 ? this.go(items.slice(0, -1), 'replace') : undefined;
  }
  dispose(): void {
    this.navigation.removeEventListener('navigate', this.onNavigate);
    this.navigation.removeEventListener('currententrychange', this.onChange);
    if (this.state.list === (this as NavigationEntries<unknown>)) this.state.list = undefined;
  }
  [Symbol.dispose](): void { this.dispose(); }
}
/** Bound to the window of the nearest render root; released with the current scope. */
function entries<E>(options: EntriesOptions<E>): NavigationEntries<E> {
  const list = new NavigationEntries(currentRoot().window, options);
  if (Scope.current()) defer(() => list.dispose());
  return list;
}

// ───────── display ─────────

export interface SceneProps<E> { readonly entries: readonly E[]; content(entry: E): Child }
export type Scene<E> = (props: SceneProps<E>) => Child;
export interface NavigationStackProps<E> { entries: Iterable<E>; scene: Scene<E>; by?: (entry: E) => unknown; children: (entry: E) => Child }

class InstanceView<N> extends RenderView {
  constructor(private readonly instance: Instance<N>) { super(); }
  override mount<M>(place: Place<M>): void { this.instance.place(place as unknown as Place<N>); }
}
class Instance<N> {
  leaving = false;
  placed: object | undefined;
  release: (() => void) | undefined;
  /** What had the focus when the page was covered. */
  private focus: Element | undefined;
  readonly view: RenderView;
  constructor(readonly owner: Scope, readonly holder: N, readonly start: N, readonly end: N) {
    this.view = new InstanceView(this);
  }
  private nodes(host: Place<N>['host']): N[] {
    const nodes: N[] = [];
    for (let node: N | null = this.start; node !== null; node = host.next(node)) { nodes.push(node); if (node === this.end) break; }
    return nodes;
  }
  /** Moves the mounted nodes into the scene's place, from the holder or from the place that still shows them; they come back to the holder
   *  (state kept) when the last place drops them. */
  place(place: Place<N>): void {
    if (this.leaving || this.owner.disposed) return;
    const host = place.host, renderer = place.renderer, token = {};
    for (const node of this.nodes(host)) host.insert(place.parent, node, place.before);
    renderer.relocate(this.holder, place.parent);
    this.placed = token;
    const current = (): boolean => this.placed === token && !this.leaving && !this.owner.disposed;
    defer(() => {
      if (!current()) return;
      this.placed = undefined;
      // New content (e.g. a resolved Await) must also wait for a place.
      this.release ??= renderer.stage(this.owner, () => {});
      renderer.unrelocate(this.holder);
      const nodes = this.nodes(host), focused = host.focused();
      this.focus = focused !== null && nodes.some(node => host.hasFocus(node)) ? host.element(focused) : undefined;
      for (const node of nodes) host.insert(this.holder, node, null);
      // Out of the window it cannot keep the focus. A scene that shows the page at another place does so before this runs.
      queueMicrotask(() => { if (this.placed === undefined && !this.leaving && !this.owner.disposed) renderer.blurFocus(this.owner); });
    });
    const release = this.release;
    if (!release) return;
    // An inner stack can change its selection before the outer scene appears.
    const commit = (): void => {
      if (!current()) return;
      this.release = undefined;
      release();
      const element = this.focus;
      this.focus = undefined;
      // Back where it was, unless something else has it once the page above is gone.
      if (element) queueMicrotask(() => { if (current() && host.focused() === null && host.refocuses(host.target(element))) element.focus({ preventScroll: true }); });
    };
    if (renderer.isStaged()) renderer.afterInsert(commit);
    else renderer.transaction(commit);
  }
}
class StackSceneProps<E> implements SceneProps<E> {
  constructor(private readonly snapshot: ReadonlySignal<readonly E[]>, readonly content: (entry: E) => Child) {}
  get entries(): readonly E[] { return this.snapshot.value; }
}
class StackView<E> extends RenderView {
  constructor(readonly props: NavigationStackProps<E>) { super(); }
  override mount<N>(place: Place<N>): void { const owner = scope(); owner.run(() => this.build(owner, place)); }
  private build<N>(owner: Scope, place: Place<N>): void {
    const renderer = place.renderer, host = place.host, props = this.props;
    const instances = new Map<unknown, Instance<N>>();
    const identity = (entry: E): unknown => props.by ? props.by(entry) : entry as unknown;
    const snapshot = computed((): readonly E[] => Array.from(props.entries));
    const ensure = (entry: E): Instance<N> => {
      const id = identity(entry);
      let instance = instances.get(id);
      if (instance && !instance.leaving) return instance;
      untracked(() => owner.run(() => {
        // Entries are mounted once into a detached holder bracketed by markers; scenes move the bracket in and out.
        const content = scope(), holder = host.createElement('view'), start = createMarker(host), end = createMarker(host);
        scopeRow(content, id);
        host.insert(holder, start, null); host.insert(holder, end, null);
        const made = new Instance<N>(content, holder, start, end);
        instance = made; instances.set(id, made);
        made.release = renderer.stage(content, () => content.run(() => {
          renderer.own(holder); renderer.own(start); renderer.own(end);
          mount(props.children(entry), new Place(renderer, holder, end));
        }));
      }));
      return instance!;
    };
    effect(() => {
      const list = snapshot.value, alive = new Set<unknown>();
      untracked(() => {
        for (const entry of list) { alive.add(identity(entry)); ensure(entry); }
        for (const [id, instance] of [...instances]) if (!alive.has(id) && !instance.leaving) {
          instance.leaving = true; instances.delete(id);
          void renderer.retire(instance.owner, 'sync');
        }
      });
    });
    const content = (entry: E): Child => {
      const instance = instances.get(identity(entry)) ?? (untracked(() => snapshot.value).includes(entry) ? ensure(entry) : undefined);
      return instance && !instance.leaving ? instance.view : null;
    };
    const region = new Region(place, owner, 'sync');
    let previous: Scene<E> | undefined;
    effect(() => {
      const Scene = props.scene;
      if (Scene === previous) return;
      previous = Scene;
      untracked(() => region.show(() => Scene(new StackSceneProps(snapshot, content))));
    });
  }
}
/** `<NavigationStack entries scene by?>{(e) => …}</NavigationStack>`: entries stay mounted while listed; scenes place them. */
export function NavigationStack<E>(props: NavigationStackProps<E>): Child { return new StackView(props); }

/** Shows only the last entry. */
export function Single<E>(p: SceneProps<E>): Child {
  return expression(() => { const list = p.entries, last = list[list.length - 1]; return last === undefined ? null : p.content(last); });
}
/** The last entry as a sheet over the one below it. */
export function Sheet<E>(p: SceneProps<E>): Child {
  return View({ style: { position: 'relative', flexGrow: 1 }, children: [
    expression(() => { const list = p.entries, below = list.length > 1 ? list[list.length - 2] : list[0]; return below === undefined ? null : p.content(below); }),
    expression(() => {
      const list = p.entries; if (list.length < 2) return null;
      // A sheet is a modal dialog for screen readers, as on iOS.
      return View({ use: [a11y({ role: 'dialog', modal: true })], style: { position: 'absolute', left: 0, right: 0, bottom: 0, top: '10%' }, children: p.content(list[list.length - 1]!) });
    }),
  ] });
}
/** List and detail side by side: the list pane shows the last non-detail entry, the detail pane the last entry when it is a detail. */
export function ListDetail<E>(p: SceneProps<E> & { isDetail?: (entry: E) => boolean }): Child {
  const isDetail = (entry: E, index: number): boolean => p.isDetail ? p.isDetail(entry) : index > 0;
  const split = computed(() => {
    const list = p.entries;
    let master: E | undefined, detail: E | undefined;
    for (let i = list.length - 1; i >= 0; i--) if (!isDetail(list[i]!, i)) { master = list[i]; break; }
    const last = list[list.length - 1];
    if (last !== undefined && isDetail(last, list.length - 1)) detail = last;
    return { master, detail };
  });
  return View({ style: { display: 'flex', flexDirection: 'row', flexGrow: 1 }, children: [
    View({ style: { flexGrow: 1, flexBasis: 0 }, children: expression(() => { const m = split.value.master; return m === undefined ? null : p.content(m); }) }),
    View({ style: { flexGrow: 2, flexBasis: 0 }, children: expression(() => { const d = split.value.detail; return d === undefined ? null : p.content(d); }) }),
  ] });
}
NavigationStack.entries = entries;
NavigationStack.Single = Single;
NavigationStack.Sheet = Sheet;
NavigationStack.ListDetail = ListDetail;
