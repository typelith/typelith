import { NativeMenus } from "./native-menu.js";
import { createSurfaceWindow, finishWindow, surfaceOwners } from "../../window/owner.js";
import type { Window } from "../../window/window.js";
import { WindowKeys, primaryWindowKeys } from "../input/window-keys.js";
import { WindowMotionRegistry } from "../resources/motion-state.js";
import type { SelectionState } from "../input/selection.js";
import type { ObserverState } from "../window/resize.js";
import type { RafState } from "../window/raf.js";
import { Segments, slotOf, EVENT_RECORD } from "../protocol/segments.js";
import type { StyleTable } from "./hot-tables.js";
import { createLapisHost, type LapisCompositor } from "lith:native:lapis";
import type { NativeElement, NativeHost } from "./adapter.js";
import type { Listener } from "../../dom/events.js";
import type { UiEventName } from "../protocol/contract.js";
import type { InputState, TextField, EditHost } from "../input/input.js";
import type { ImageBook } from "../resources/image.js";
import { EVENT_VALUE_CHANGE } from "../protocol/presented.js";
import { UI_EVENTS_EVENTS_ROW_BYTES, UI_EVENTS_HEADER_BYTES } from "../protocol/ui-events.gen.js";
import type { NativeAnchor } from "../window/anchors.js";
import type { PathState } from "./path-native.js";
import type { NativeAccessibility } from "./native-a11y.js";
import type { Announcement } from "../../a11y/live.js";

export { EVENT_RECORD } from "../protocol/segments.js";
/** Records per drain: as many as one UiEvents slot holds (ManagedEvents::capacity in Rust), so a shorter batch is the last one. */
const EVENT_RING_SIZE = Math.floor((65536 - UI_EVENTS_HEADER_BYTES) / UI_EVENTS_EVENTS_ROW_BYTES);

/** The predicates of one attribute (PRED_BY_ATTR row): bit k matches when the value is values[k] (or, values[k] null, when the attribute
 *  is present); mask is every bit of the row. */
export class AttributePredicates {
  mask = 0;
  readonly bits: number[] = [];
  readonly values: (string | null)[] = [];
}

/** Keep the first attribute inline. Allocate parallel arrays only on promotion. */
export class NodeAttributes {
  ids: number[] | undefined;
  values: string[] | undefined;
  constructor(readonly node: number, public id: number, public value: string) {}
  get(key: number): string | null {
    if (!this.ids) return key === this.id ? this.value : null;
    const i = this.ids.indexOf(key);
    return i < 0 ? null : this.values![i]!;
  }
  update(key: number, next: string | null): void {
    if (!this.ids) {
      if (key === this.id) { this.value = next!; return; }
      this.ids = [this.id];
      this.values = [this.value];
      this.value = '';
    }
    const i = this.ids.indexOf(key);
    if (next === null) { this.ids.splice(i, 1); this.values!.splice(i, 1); }
    else if (i >= 0) this.values![i] = next;
    else { this.ids.push(key); this.values!.push(next); }
  }
}

type Listeners = Listener[];
export class NodeListeners {
  mask = 0;
  private kind: UiEventName | undefined;
  private list: Listeners | undefined;
  private rest: Map<UiEventName, Listeners> | undefined;
  get size(): number { return (this.list ? 1 : 0) + (this.rest?.size ?? 0); }
  get(kind: UiEventName): Listeners | undefined { return kind === this.kind ? this.list : this.rest?.get(kind); }
  set(kind: UiEventName, list: Listeners): void {
    if (!this.list) { this.kind = kind; this.list = list; }
    else (this.rest ??= new Map<UiEventName, Listeners>()).set(kind, list);
  }
  delete(kind: UiEventName): void {
    if (kind === this.kind) { this.kind = undefined; this.list = undefined; }
    else this.rest?.delete(kind);
  }
}

/** JS-owned state has exactly the lifetime of its compositor session. */
const liveSessions = new Set<NativeWindowSession>();
export function getLiveNativeSessions(): Iterable<NativeWindowSession> {
  return liveSessions;
}

export class NativeWindowSession {
  private currentWindow: Window | undefined;
  get window(): Window {
    if (this.currentWindow === undefined) this.currentWindow = createSurfaceWindow<Window>();
    return this.currentWindow;
  }
  set window(win: Window) {
    this.currentWindow = win;
  }
  peekWindow(): Window | undefined {
    return this.currentWindow;
  }
  readonly keys: WindowKeys;
  /** The newest live render supplies the context for events outside a node's handler. */
  readonly windowHosts: NativeHost[] = [];
  inWindow(run: () => void): void {
    for (let i = this.windowHosts.length - 1; i >= 0; --i) {
      const root = this.windowHosts[i]!.context;
      if (root && !root.owner?.disposed) { root.event(run); return; }
    }
    run();
  }
  back: import('../window/back.js').BackChain | undefined;
  readonly menus = new NativeMenus();
  private nextExit = 0;
  private readonly exits = new Map<number, { ticket: number; finish: () => void }>();
  beginExit(node: number, pop: boolean): Promise<void> {
    const ticket = this.nextExit = (this.nextExit + 1) >>> 0 || 1;
    this.segments.exitLease(node, ticket, pop);
    return new Promise<void>(finish => { this.exits.set(node, {ticket, finish}); });
  }
  settleExit(node: number, ticket?: number): void {
    const lease = this.exits.get(node);
    if (lease && (ticket === undefined || lease.ticket === ticket)) {
      this.exits.delete(node);
      lease.finish();
    }
  }
  readonly motion = new WindowMotionRegistry();
  /** Anchored overlays by node (anchors.ts). */
  readonly anchors = new Map<number, NativeAnchor>();
  selection: SelectionState | undefined;
  frames: RafState | undefined;
  /** The ResizeObservers that observe something, by the id they got when they first did. */
  readonly observers = new Map<number, ObserverState>();
  lastObserver = 0;
  /** `<Path>` / `<Svg>` attributes by node (path-native.ts). */
  readonly paths = new Map<number, PathState>();
  /** The mounted hosts' accessibility, and the announcements that wait for the next frame's update (native-a11y.ts). */
  readonly accessibility: { readonly hosts: NativeAccessibility[]; held: Announcement[] | undefined } = { hosts: [], held: undefined };
  private host: LapisCompositor | undefined;
  get disposed(): boolean { return this.host === undefined; }
  // Pending segments never delete handles. Generation checks do not
  // observe queued topology or property writes.
  get handleHost(): LapisCompositor {
    if (!this.host) throw new Error("lapis: the session is disposed");
    return this.host;
  }
  get compositor(): LapisCompositor {
    const host = this.handleHost;
    this.segments.flushMutations();
    return host;
  }
  /** For a call about `node` alone. `compositor` sends every write first, so a mount that used it sent a packet per element. */
  hostFor(node: number): LapisCompositor {
    const host = this.handleHost;
    this.segments.flushFor(node);
    return host;
  }
  readonly elementsBySlot: (NativeElement | undefined)[] = [undefined];
  readonly listenersBySlot: (NodeListeners | undefined)[] = [undefined];
  readonly attrsBySlot: (NodeAttributes | undefined)[] = [undefined];
  readonly interactiveNodes = new Set<number>();
  readonly textFieldsBySlot: (TextField | undefined)[] = [undefined];
  styles: StyleTable | undefined;
  readTables: (() => string) | undefined;
  revision = "";
  iconData = "";
  iconIds = new Map<string, number>();
  words = new Set<string>();
  exact = new Set<string>();
  readonly classes = new Map<string, number>();
  readonly classCache = new Map<string, number>();
  readonly classWarnings = new Map<string, number>();
  /** The aria-* / data-* predicates of the program (registerAttrVariants), state-word bit ATTR_BIT0 + k each. */
  predicates: string[] = [];
  /** PRED_BY_ATTR: attribute id → its predicates' bits and expected values, built once at registration. */
  readonly predicatesByAttr: (AttributePredicates | undefined)[] = [];
  /** data-[state=X] values of the program → value id (plan S6.2 (b)): compared by value, no state-word bit. */
  readonly stateIds = new Map<string, number>();
  input: InputState | undefined;
  processImages: (() => void) | undefined;
  readonly imageSourcesBySlot: (string | undefined)[] = [undefined];
  readonly imageCache = new Map<string, number>();
  images: ImageBook | undefined;
  readonly editHosts = new Set<EditHost>();
  /** Barrier records of this frame (edit_route.rs): the platform holds later keys until each is answered. */
  readonly barriers: number[] = [];
  readonly copyHooks = new Set<() => boolean>();
  readonly focusObservers = new Set<() => void>();
  readonly captureObservers = new Set<(node: number) => void>();
  userScheme: 'light'|'dark'|'system' = 'system';
  readonly metricObservers = new Set<() => void>();
  readonly blockers = new Set<(node: number) => boolean>();
  focusDepth = 0;
  /**
   * Frame windows the compositor writes into, read by index. `eventRing`: pollEvents
   * drains the batch's events into it, EVENT_RECORD numbers each; `presentedWindow`: readPresented's
   * [flags, x, y, w, h, scaleX, scaleY, opacity, scrollX, scrollY].
   */
  readonly eventRing = new Float64Array(EVENT_RECORD * EVENT_RING_SIZE);
  readonly presentedWindow = new Float64Array(10);
  /** The record nextEvent handed out: its offset in eventRing. */
  eventAt = 0;
  private eventCount = 0;
  private eventNext = 0;
  /**
   * The next event of the current batch, or 0 at its end (the next call starts a new batch). One pollEvents call drains
   * the batch into the ring (again only when it came back full). A ValueChange that a value write made stale (   * also a write by a handler of an earlier event of this batch) is dropped here, when it is reached.
   */
  nextEvent(): number {
    const ring = this.eventRing;
    for (;;) {
      if (this.eventNext === this.eventCount) {
        const ended = this.eventCount > 0 && this.eventCount < EVENT_RING_SIZE;
        this.eventNext = this.eventCount = 0;
        if (ended) return 0;
        this.eventCount = this.segments.poll(ring);
        if (this.eventCount === 0) return 0;
      }
      const at = EVENT_RECORD * this.eventNext++;
      const kind = ring[at]!;
      if (kind === EVENT_VALUE_CHANGE && this.compositor.valueEventStale(ring[at + 1]!, ring[at + 3]!)) continue;
      this.eventAt = at;
      return kind;
    }
  }
  readonly segments: Segments;
  constructor(primary = false) {
    this.keys = primary ? primaryWindowKeys : new WindowKeys();
    this.host = createLapisHost();
    this.segments = new Segments(this.host, () => this.requestFrame());
    liveSessions.add(this);
  }
  /**
   * Armed while the frame loop waits for T0 (app.ts frameYielding). The first write buffered or
   * animation frame requested meanwhile asks T0 for one notified frame, which runs the next frameBegin.
   */
  frameWaitArmed = false;
  requestFrame(): void {
    if (!this.frameWaitArmed || !this.host) return;
    this.frameWaitArmed = false;
    this.host.requestFrame();
  }
  private readonly inputWaits: (() => void)[] = [];
  /** Those that asked before the frame now with the compositor began. */
  private readonly inputDue: (() => void)[] = [];
  /**
   * Runs `fn` once the input that has arrived by now is dispatched. Input comes through the compositor's frames, so after a slow
   * one a timer runs before moves that are older than it: a timer that judges what a finger did asks here first.
   */
  afterInput(fn: () => void): void {
    this.inputWaits.push(fn);
    this.requestFrame();
  }
  get awaitsInput(): boolean { return this.inputWaits.length + this.inputDue.length > 0; }
  /** A frame begins: when it has ended, the compositor has passed on all input from before now. */
  inputAsked(): void { this.inputDue.push(...this.inputWaits.splice(0)); }
  inputRead(): void {
    for (const fn of this.inputDue.splice(0)) if (!this.disposed) fn();
  }
  /** Allocate every slot explicitly: these tables never contain sparse holes. */
  prepareNode(node: number): number {
    const slot = slotOf(node);
    while (this.elementsBySlot.length <= slot) {
      this.elementsBySlot.push(undefined);
      this.listenersBySlot.push(undefined);
      this.attrsBySlot.push(undefined);
      this.textFieldsBySlot.push(undefined);
      this.imageSourcesBySlot.push(undefined);
    }
    return node;
  }
  clearNode(node: number): void {
    if (node <= 0) return;
    const slot = slotOf(node);
    this.elementsBySlot[slot] = undefined;
    this.listenersBySlot[slot] = undefined;
    this.attrsBySlot[slot] = undefined;
    this.textFieldsBySlot[slot] = undefined;
    const input = this.input;
    if (input) {
      if (input.focus === node) input.focus = 0;
      for (const pointer of input.pointers.values()) {
        if (pointer.capture === node) pointer.capture = 0;
        if (pointer.target === node) pointer.target = 0;
      }
      if (input.space === node) input.space = 0;
      if (input.root === node) input.root = 0;
      if (input.layer === node) input.layer = 0;
      if (input.upper === node) input.upper = 0;
      if (input.origin === node) input.origin = 0;
    }
    this.clearImage(node);
  }
  clearImage(node: number): void {
    const slot = slotOf(node), src = this.imageSourcesBySlot[slot];
    this.imageSourcesBySlot[slot] = undefined;
    if (src === undefined || !this.images) return;
    const users = this.images.users.get(src);
    if (users?.delete(node) && users.size === 0) {
      const pending = this.images.blobs.get(src);
      this.images.blobs.delete(src);
      const key = this.images.shown.get(src);
      if (key !== undefined && src.startsWith("blob:") && this.imageCache.has(key)) {
        this.images.idle.set(src, key);
        this.images.users.delete(src);
        return;
      }
      if (key !== undefined) {
        this.imageCache.delete(key);
        if (src.startsWith("asset://") || src.startsWith("blob:") || src.startsWith("native://")) this.compositor.discardImage(key);
      }
      this.images.users.delete(src); this.images.shown.delete(src); this.images.revisions.delete(src);
      pending?.cancel?.();
    }
  }

  dispose(): void {
    liveSessions.delete(this);
    const host = this.host;
    // Clear the installed bar while its publisher can still reach the compositor.
    try {
      try { this.menus.dispose(); } finally {
        this.host = undefined;
        try { if (this.currentWindow) finishWindow(this.currentWindow); } finally { host?.stop(); }
      }
    } finally {
      this.windowHosts.length = 0;
      if (this.keys !== primaryWindowKeys) this.keys.clear();
      this.elementsBySlot.length = this.listenersBySlot.length = 0;
      this.interactiveNodes.clear();
      this.attrsBySlot.length = this.textFieldsBySlot.length = this.imageSourcesBySlot.length = 0;
      this.images?.loads.dispose();
      this.observers.clear(); this.paths.clear();
      this.accessibility.hosts.length = 0; this.accessibility.held = undefined;
      this.selection = undefined;
      if (this.frames && this.frames.timer !== 0) {
        clearTimeout(this.frames.timer);
        this.frames.timer = 0;
      }
      this.frames = undefined;
      for (const lease of this.exits.values()) lease.finish();
      this.exits.clear();
      this.motion.clear();
      this.anchors.clear();
      this.styles = undefined; this.readTables = undefined;
      this.revision = ""; this.iconData = ""; this.iconIds.clear(); this.words.clear(); this.exact.clear();
      this.classes.clear(); this.classCache.clear(); this.classWarnings.clear(); this.predicates.length = 0; this.predicatesByAttr.length = 0; this.stateIds.clear();
      this.input = undefined; this.processImages = undefined; this.imageCache.clear(); this.images = undefined;
      this.editHosts.clear(); this.copyHooks.clear(); this.focusObservers.clear();
      this.captureObservers.clear(); this.metricObservers.clear(); this.blockers.clear(); this.focusDepth = 0;
    }
  }
}

/** The classes, icons and fonts of the program: every session starts with them. */
let program: (() => void) | undefined;
export function registerSurfaceProgram(setup: () => void): void {
  getNativeSession();
  program = setup;
  setup();
}

// Native scene tasks share one isolate. Await continuations retain the
// session that created them. The default entry still owns a single session.
const surfaceContext = new AsyncLocalStorage<NativeWindowSession>();
surfaceOwners.context = surfaceContext;
export function withSurface<T>(owner: NativeWindowSession, body: () => T): T {
  return surfaceContext.run(owner, body);
}
export function createNativeWindowSession(id: number): NativeWindowSession {
  const owner = new NativeWindowSession();
  owner.compositor.selectScene(id);
  if (program) withSurface(owner, program);
  return owner;
}
export function getNativeSession(): NativeWindowSession {
  const active = surfaceContext.getStore();
  if (active) return active;
  const session = surfaceOwners.primary;
  if (session instanceof NativeWindowSession) return session;
  const first = surfaceOwners.primary = new NativeWindowSession(true);
  program?.();
  return first;
}
export function getNativeHost(): LapisCompositor { return getNativeSession().compositor; }
export function hostFor(node: number): LapisCompositor { return getNativeSession().hostFor(node); }
export function disposeNativeSession(): void {
  const current = getNativeSession();
  if (current === surfaceOwners.primary) surfaceOwners.primary = undefined;
  current?.dispose();
}
