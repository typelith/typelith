// Based on the alien-signals push/pull algorithm (MIT).
// Writes push Pending through subscriber links; reads pull and compare revisions.
// Ownership is separate from dependencies, as in the original Lapis adaptation.
import { atCaller, effect as effectMacro, signal as signalMacro } from '#macros';
import type { RefreshTree } from './refresh.js';
export interface Subscription { unsubscribe(): void; [Symbol.dispose](): void }
export interface Effect { dispose(): void; [Symbol.dispose](): void }
export interface ReadonlySignal<T> {
  readonly value: T;
  peek(): T;
  subscribe(fn: (value: T) => void): Subscription;
}
export interface Signal<T> extends ReadonlySignal<T> { value: T }
interface Options<T> { equals?: (a: T, b: T) => boolean }

class Link {
  nextSub: Link | undefined = undefined;
  constructor(
    public version: number, public dep: ReactiveNode, readonly sub: ReactiveNode,
    public prevDep: Link | undefined, public nextDep: Link | undefined,
    public prevSub: Link | undefined,
  ) {}
}
class ReactiveNode {
  deps: Link | undefined = undefined;
  depsTail: Link | undefined = undefined;
  subs: Link | undefined = undefined;
  subsTail: Link | undefined = undefined;
  /** dep → link for a subscriber that read more than INDEXED_DEPS sources in its current run (rebuilt each run). */
  depIndex: Map<ReactiveNode, Link> | undefined = undefined;
  version = 0;
  pending = false;
  /** Its links are in the lists of what it reads, so a write there reaches it. A computed that nothing reads is only in its own list. */
  attached = true;
  /** An owner that is out of use; a computed never is. */
  disposed = false;
  refresh(): void {}
  unobserved(_asyncDeps: Map<ReactiveNode, boolean>): void {}
  /** A new link of a subscriber that is in no list reads it. */
  readOnce(): void {}
  /** What a subscriber is to follow from now on: another node when this one is out of use. */
  live(): ReactiveNode { return this; }
  /** Out of use, and what it stood for has another value since. */
  stale(): boolean { return false; }
}
/** A cleanup result to await: an object (or function) with a `then` method. Primitives such as `map.delete(key)`'s boolean are ignored. */
function isThenable(value: unknown): value is PromiseLike<void> {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof (value as { then?: unknown }).then === 'function';
}
/** A cleanup may return anything (`() => map.delete(key)`); only a thenable result is awaited. */
class Registration {
  next: Registration | undefined = undefined;
  constructor(readonly dispose: () => unknown, public previous: Registration | undefined) { if (previous) previous.next = this; }
}
class Owner extends ReactiveNode {
  registrations: Registration | undefined = undefined;
  readonly ownerParent: Owner | undefined = owner;
  depth = 0;
  /** This owner's place among its parent's cleanups, until it is disposed. */
  parentRegistration: Registration | undefined;
  constructor() { super(); if (this.ownerParent !== undefined) this.depth = this.ownerParent.depth + 1; }
  detach(): void {
    if (this.parentRegistration) this.ownerParent?.unregister(this.parentRegistration);
    this.parentRegistration = undefined;
  }
  register(fn: () => unknown): Registration {
    this.registrations = new Registration(fn, this.registrations);
    return this.registrations;
  }
  unregister(entry: Registration): void {
    if (entry.next) entry.next.previous = entry.previous;
    else if (this.registrations === entry) this.registrations = entry.previous;
    if (entry.previous) entry.previous.next = entry.next;
    entry.next = entry.previous = undefined;
  }
  cleanup(): void {
    const previousSub = activeSub;
    const previousOwner = owner, previousEnding = ending;
    activeSub = undefined;
    owner = undefined;
    ending = this;
    try {
      while (this.registrations !== undefined) {
        const entry = this.registrations;
        this.unregister(entry);
        try {
          const result = entry.dispose();
          if (isThenable(result)) {
            registerAsyncCleanup(this, result);
          }
        } catch (error) {
          if (disposalWait !== undefined) disposalWait.error(this, error);
          else routeError(this, error);
        }
      }
    } finally { activeSub = previousSub; owner = previousOwner; ending = previousEnding; }
  }
  dispose(): void {
    if (this.disposed) return;
    batch(() => {
      this.disposed = true;
      clearDeps(this);
      this.cleanup();
    });
  }
  [Symbol.dispose](): void { this.dispose(); }
}
// (TSS1082): narrow a concrete Owner, not polymorphic this & Scope.
function registerAsyncCleanup(context: Owner, result: PromiseLike<void>): void {
  if (context instanceof Scope) disposalWait!.add(result, context);
  else {
    // Consume the rejected result as well as reporting the invalid cleanup.
    Promise.resolve(result).catch(() => {});
    throw new Error('Async cleanup is not allowed in an effect');
  }
}
const orphans = new Set<ReactiveNode>();
let activeSub: ReactiveNode | undefined = undefined;
let probing = false;
let probed = false;
let owner: Owner | undefined = undefined;
/** Whose cleanups run now. They have no owner: what one makes would never be cleaned up. */
let ending: Owner | undefined = undefined;
let batchDepth = 0;
let flushing = false;
let serial = 0;
let epoch = 0;
/** Reactions to run, a binary min-heap on (owner depth, creation order): parents before children, then creation order. */
const queue: Reaction[] = [];
let eventHead: EventJob | undefined = undefined;
let eventTail: EventJob | undefined = undefined;
let hasError = false;
let firstError: unknown = undefined;
/** Deterministic work counters for scaling tests: dependency links probed by tracked reads, and queue comparisons. */
export class SignalWork { trackProbes = 0; queueSteps = 0 }
export const signalWork = new SignalWork();
/** Above this many sources in one run, a subscriber's repeated-read lookup goes through `depIndex` instead of its link list. */
const INDEXED_DEPS = 8;
export interface EventSource {
  lastEpoch: number;
  reruns: number;
  unsubscribe(): void;
}
class EventJob {
  next: EventJob | undefined = undefined;
  constructor(readonly fn: () => void, readonly context: Owner | undefined, readonly source?: EventSource) {}
}
function handleError(context: Owner | undefined, error: unknown, callback = false): void {
  let current = context;
  let failure = error;
  while (current !== undefined) {
    if (current instanceof Scope && current.onError !== undefined && !(callback && current.renderOnly)) {
      const handler = current.onError;
      try { untracked(() => handler(failure)); return; }
      catch (next) { failure = next; }
    }
    current = current.ownerParent;
  }
  throw failure;
}
/** Hands an error caught outside any scope (a queued collection change) to the boundary around `scope`; throws with none. */
export function raise(scope: Scope, error: unknown): void { handleError(scope, error); }
/** An app callback failed (callbacks.ts): to the `onError` around it, else thrown back. */
export function callbackFailed(context: Owner | undefined, error: unknown): void { handleError(context, error, true); }
export function currentOwner(): Owner | undefined { return owner; }
/** The scope a running cleanup belongs to. */
export function endingScope(): Scope | undefined {
  let at = ending;
  while (at !== undefined && !(at instanceof Scope)) at = at.ownerParent;
  return at;
}
function routeError(context: Owner | undefined, error: unknown): boolean {
  try { handleError(context, error); return true; }
  catch (failure) { if (!hasError) { firstError = failure; hasError = true; } return false; }
}
function track(dep: ReactiveNode): void {
  const sub = activeSub;
  if (probing && sub === undefined) probed = true;
  // A reaction that disposed itself mid-run links nothing more.
  if (sub === undefined || sub.disposed) return;
  // Repeated reads retain the revision of the last read, including read/write/read. The list is rebuilt on every run, so a
  // repeated read finds its link at the tail, in the first few links, or (many sources) through the run's index.
  const tail = sub.depsTail;
  ++signalWork.trackProbes;
  if (tail !== undefined && tail.dep === dep) { tail.version = dep.version; return; }
  const index = sub.depIndex;
  let count = 0;
  if (index !== undefined) {
    const found = index.get(dep);
    if (found !== undefined) { found.version = dep.version; return; }
  } else {
    for (let existing = sub.deps; existing !== undefined; existing = existing.nextDep) {
      ++signalWork.trackProbes;
      if (existing.dep === dep) { existing.version = dep.version; return; }
      ++count;
    }
  }
  const link = new Link(dep.version, dep, sub, tail, undefined, undefined);
  sub.depsTail = link;
  if (tail !== undefined) tail.nextDep = link;
  else sub.deps = link;
  if (sub.attached) subscribe(link);
  else if (dep instanceof Observation) attach(sub); // a request runs while something waits for it
  else dep.readOnce();
  if (index !== undefined) index.set(dep, link);
  else if (count >= INDEXED_DEPS) {
    const built = new Map<ReactiveNode, Link>();
    for (let existing = sub.deps; existing !== undefined; existing = existing.nextDep) built.set(existing.dep, existing);
    sub.depIndex = built;
  }
}
/** Puts a link into the list of its source, which gets its own sources' writes from then on. */
function subscribe(link: Link): void {
  // Another reader may have made a new slot for this key since the memo last read it.
  const live = link.dep.live();
  if (live !== link.dep) {
    const index = link.sub.depIndex;
    index?.delete(link.dep);
    link.dep = live;
    link.version = live.version;
    index?.set(live, link);
  }
  const { dep } = link, last = dep.subsTail;
  if (!dep.attached) attach(dep);
  link.prevSub = last;
  dep.subsTail = link;
  if (last !== undefined) last.nextSub = link;
  else dep.subs = link;
}
function attach(node: ReactiveNode): void {
  node.attached = true;
  for (let link = node.deps; link !== undefined; link = link.nextDep) subscribe(link);
}
/** Takes the links of `sub` out of the lists of its sources; it keeps its own, to see later whether it is out of date. */
function detach(sub: ReactiveNode): void {
  if (!sub.attached) return;
  for (let link = sub.depsTail; link !== undefined; link = link.prevDep) {
    const prev = link.prevSub;
    const next = link.nextSub;
    if (prev !== undefined) prev.nextSub = next;
    else link.dep.subs = next;
    if (next !== undefined) next.prevSub = prev;
    else link.dep.subsTail = prev;
    link.prevSub = link.nextSub = undefined;
    if (link.dep.subs === undefined) orphans.add(link.dep);
  }
  sub.attached = false;
}
function clearDeps(sub: ReactiveNode): void {
  const { attached } = sub;
  detach(sub);
  sub.attached = attached;
  sub.deps = undefined;
  sub.depsTail = undefined;
  sub.depIndex = undefined;
}
function changed(node: ReactiveNode): boolean {
  let link = node.deps;
  while (link !== undefined) {
    // A dependency that throws counts as changed: the body runs again, meets the error where it reads, and tracks anew.
    try { link.dep.refresh(); } catch { return true; }
    if (link.version !== link.dep.version || link.dep.stale()) return true;
    link = link.nextDep;
  }
  return false;
}
function runsBefore(a: Reaction, b: Reaction): boolean {
  ++signalWork.queueSteps;
  return a.depth < b.depth || (a.depth === b.depth && a.order < b.order);
}
// (depth, order) is unique per reaction and a reaction is queued at most once, so popping the minimum runs exactly the order
// of a sorted queue, in O(log R) per reaction instead of a sorted insertion's O(R).
function enqueue(reaction: Reaction): void {
  if (reaction.queued || reaction.disposed) return;
  reaction.queued = true;
  let at = queue.length;
  queue.push(reaction);
  while (at > 0) {
    const up = (at - 1) >> 1, parent = queue[up]!;
    if (!runsBefore(reaction, parent)) break;
    queue[at] = parent; at = up;
  }
  queue[at] = reaction;
}
function dequeue(): Reaction {
  const first = queue[0]!, last = queue.pop()!, n = queue.length;
  if (n > 0) {
    let at = 0;
    for (;;) {
      let child = 2 * at + 1;
      if (child >= n) break;
      if (child + 1 < n && runsBefore(queue[child + 1]!, queue[child]!)) child++;
      if (!runsBefore(queue[child]!, last)) break;
      queue[at] = queue[child]!; at = child;
    }
    queue[at] = last;
  }
  return first;
}
function propagate(dep: ReactiveNode): void {
  let link = dep.subs;
  while (link !== undefined) {
    const sub = link.sub;
    if (!sub.pending) {
      sub.pending = true;
      if (sub instanceof Reaction) enqueue(sub);
      else propagate(sub);
    }
    link = link.nextSub;
  }
}
/** Counts every new version of a source: while it stands still, no computed is out of date. */
let writes = 0;
class Cell<T> extends ReactiveNode implements Signal<T> {
  constructor(private current: T, public equals: ((a: T, b: T) => boolean) | undefined) { super(); }
  get value(): T { track(this); return this.current; }
  set value(value: T) {
    if (this.equals === undefined ? this.current === value : this.equals(this.current, value)) return;
    this.current = value;
    ++this.version;
    ++writes;
    propagate(this);
    flush();
  }
  peek(): T { return this.current; }
  subscribe(fn: (value: T) => void): Subscription { return subscribeSignal(this, fn); }
}
/** The signal of one key of a collection, which drops it (`gone`) when nothing subscribes to it any more. */
export class Slot<T> extends Cell<T> {
  private retired = false;
  constructor(private readonly read: () => T, private readonly gone: () => void, private readonly renew: () => Slot<T>) { super(read(), undefined); }
  override live(): ReactiveNode { return this.retired ? this.renew() : this; }
  override stale(): boolean { return this.retired && !Object.is(this.peek(), this.read()); }
  override readOnce(): void { if (this.subs === undefined) orphans.add(this); }
  override unobserved(_asyncDeps: Map<ReactiveNode, boolean>): void {
    this.gone();
    this.retired = true;
  }
}
// Detached predecessors become orphans in turn. Reuse the result for each path in this cleanup.
function hasAsyncDependency(node: ReactiveNode, known: Map<ReactiveNode, boolean>): boolean {
  if (known.has(node)) return known.get(node)!;
  const path: Link[] = [];
  known.set(node, false);
  let link = node.deps;
  while (link !== undefined || path.length > 0) {
    if (link === undefined) { link = path.pop()!.nextDep; continue; }
    const dep: ReactiveNode = link.dep;
    if (dep instanceof Observation || known.get(dep)) {
      known.set(link.sub, true);
      for (const edge of path) known.set(edge.sub, true);
      return true;
    }
    if (known.has(dep)) { link = link.nextDep; continue; }
    known.set(dep, false);
    path.push(link);
    link = dep.deps;
  }
  return false;
}
// A revision on the pull path also covers unobserved module memos, without
// rooting them in an isolate-wide collection of subscriptions.
let formulaRevision = 0;
export function invalidateComputeds(): void { ++formulaRevision; }

class Memo<T> extends ReactiveNode implements ReadonlySignal<T> {
  /** `writes` when it was last found up to date (only while it is not attached). */
  private checked = -1;
  override unobserved(asyncDeps: Map<ReactiveNode, boolean>): void {
    // Ordinary computed caches remain valid without observers. Chains that keep
    // an async request alive end it and compute again; preserve their previous value.
    if (hasAsyncDependency(this, asyncDeps)) { clearDeps(this); this.failed = true; }
    detach(this);
    this.checked = -1;
  }
  private current: T | undefined = undefined;
  private revision = -1;
  private initialized = false;
  private evaluating = false;
  private failed = false;
  private readonly computeOwner = owner;
  constructor(private readonly fn: (prev: T | undefined) => T, private readonly equals: ((a: T, b: T) => boolean) | undefined) {
    super();
    // Nothing reads it yet: its sources do not hold it, and it compares versions when it is read.
    this.attached = false;
  }
  override refresh(): void {
    if (this.evaluating) throw new Error('Circular computed dependency');
    if (this.revision !== formulaRevision) this.failed = true;
    if (this.initialized && !this.failed && (this.attached ? !this.pending : this.checked === writes)) return;
    this.pending = false;
    this.checked = writes;
    if (this.initialized && !this.failed) {
      try { if (!changed(this)) return; }
      catch (error) { this.failed = true; throw error; }
    }
    this.evaluating = true;
    const prev = activeSub, previousOwner = owner;
    clearDeps(this);
    activeSub = this; owner = this.computeOwner;
    try {
      const value = this.fn(this.current);
      if (!this.initialized || (this.equals === undefined ? value !== this.current : !this.equals(this.current as T, value))) {
        this.current = value;
        ++this.version;
      }
      this.revision = formulaRevision;
      this.initialized = true;
      this.failed = false;
    } catch (error) { this.failed = true; this.pending = false; throw error; }
    finally { activeSub = prev; owner = previousOwner; this.evaluating = false; }
  }
  get value(): T {
    // A standalone read owns its orphan cleanup, including nested untracked reads.
    if (activeSub === undefined && !batchDepth && !flushing) return batch(() => this.read());
    return this.read();
  }
  private read(): T {
    try { this.refresh(); return this.current as T; }
    finally { track(this); }
  }
  peek(): T { return untracked(() => this.value); }
  subscribe(fn: (value: T) => void): Subscription { return subscribeSignal(this, fn); }
}
class Reaction extends Owner implements Effect {
  readonly order = ++serial;
  queued = false;
  lastEpoch = -1;
  reruns = 0;
  constructor(readonly fn: () => void) { super(); }
  execute(first = false): void {
    this.pending = false;
    this.cleanup();
    if (this.disposed) return;
    clearDeps(this);
    const prevSub = activeSub;
    const prevOwner = owner;
    activeSub = this;
    owner = this;
    try { this.fn(); }
    catch (error) { if (!routeError(this, error) && first) this.dispose(); }
    finally {
      activeSub = prevSub; owner = prevOwner;
      // What it registered after disposing itself runs now.
      if (this.disposed) { this.cleanup(); clearDeps(this); }
    }
  }
  override dispose(): void { super.dispose(); this.detach(); }
}
// A disposal tree starts synchronously; each scope retains its own completion.
class CleanupWait {
  readonly tasks: Promise<void>[] = [];
  readonly errors: unknown[] = [];
  readonly promise: Promise<void>;
  private resolve: (() => void) | undefined = undefined;
  private reject: ((error: unknown) => void) | undefined = undefined;
  settled = false;
  /** `done`: the cleanup ended without an error. */
  constructor(readonly parent: CleanupWait | undefined, readonly refreshing: boolean, private readonly done: () => void) {
    this.promise = new Promise<void>((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
  }
  hasErrors(): boolean { return this.errors.length > 0; }
  error(context: Owner, error: unknown): void {
    try { handleError(context, error); } catch (failure) { this.errors.push(failure); }
  }
  add(result: PromiseLike<void>, context: Owner): void {
    for (let ancestor: CleanupWait | undefined = this; ancestor !== undefined; ancestor = ancestor.parent) {
      if (result === ancestor.promise) return;
    }
    this.tasks.push(Promise.resolve(result).catch(error => { this.error(context, error); }));
  }
  child(wait: CleanupWait): void {
    // Repeated disposal from a descendant must not make an ancestor await itself.
    let ancestor: CleanupWait | undefined = this;
    while (ancestor !== undefined) {
      if (ancestor === wait) return;
      ancestor = ancestor.parent;
    }
    if (wait.settled && !wait.hasErrors()) return;
    this.tasks.push(wait.promise.catch(() => { this.errors.push(...wait.errors); }));
  }
  private complete(): void {
    this.settled = true;
    if (this.errors.length === 0) { this.done(); this.resolve!(); }
    else this.reject!(this.errors.length === 1 ? this.errors[0] : new AggregateError(this.errors, 'Scope cleanup failed'));
  }
  finish(): void {
    if (this.tasks.length === 0) this.complete();
    else Promise.all(this.tasks).then(() => { this.complete(); });
  }
}
let disposalWait: CleanupWait | undefined = undefined;
export class Scope extends Owner {
  private frozen: Set<Reaction> | undefined;
  pause(): void { this.frozen = new Set(); }
  hold(reaction: Reaction): boolean {
    if (!this.frozen) return false;
    this.frozen.add(reaction);
    return true;
  }
  resume(): void {
    const held = this.frozen;
    this.frozen = undefined;
    if (held) batch(() => { for (const reaction of held) enqueue(reaction); });
  }
  private completion: CleanupWait | undefined = undefined;
  private start(refreshing = false): Promise<void> {
    const parentWait = disposalWait;
    if (this.completion !== undefined) {
      if (parentWait !== undefined && parentWait !== this.completion && !(parentWait.refreshing && this.retired)) parentWait.child(this.completion);
      return this.completion.promise;
    }
    const wait = new CleanupWait(parentWait, refreshing || parentWait?.refreshing === true, () => this.detach());
    this.completion = wait;
    disposalWait = wait;
    try { super.dispose(); }
    finally {
      disposalWait = parentWait;
      wait.finish();
      if (parentWait !== undefined) parentWait.child(wait);
    }
    return wait.promise;
  }
  override dispose(): void { this.start(); }
  private retired = false;
  // The renderer takes responsibility for this completion, including exit
  // animations. A later rebuild must not wait again for an already retired tree.
  disposeSync(refreshing = false): Promise<void> | undefined {
    this.retired = true;
    const promise = this.start(refreshing);
    // Otherwise a parent still joins pending cleanup and collects failures on async disposal.
    if (refreshing) this.detach();
    return this.completion!.settled && !this.completion!.hasErrors() ? undefined : promise;
  }
  [Symbol.asyncDispose](): Promise<void> { return this.start(); }
  /** Nearest enclosing scope, skipping effect owners. */
  readonly parent: Scope | undefined = Scope.current();
  tree: RefreshTree | undefined = this.parent?.tree;
  path: string | undefined = this.parent?.path;
  readonly onError: ((error: unknown) => void) | undefined;
  /** Internal: an ErrorBoundary. Its `onError` takes errors of rendering, not of callbacks. */
  renderOnly = false;
  constructor(opts?: { onError?: (error: unknown) => void }) {
    super();
    this.onError = opts?.onError;
    if (this.ownerParent !== undefined) this.parentRegistration = this.ownerParent.register(() => {
      // A retiring ancestor joins this lease through the renderer barrier.
      if (this.frozen && !this.retired) {
        for (let parent = this.parent; parent; parent = parent.parent) if (parent.retired) return;
      }
      this.dispose();
    });
  }
  static current(): Scope | undefined {
    let current = owner;
    while (current !== undefined) {
      if (current instanceof Scope) return current;
      current = current.ownerParent;
    }
    return undefined;
  }
  run<T>(fn: () => T): T {
    if (this.disposed) throw new Error('Cannot run a disposed scope');
    const previous = owner;
    owner = this;
    try { return untracked(fn); } finally { owner = previous; }
  }
}
class SignalSubscription implements Subscription {
  constructor(readonly reaction: Effect) {}
  unsubscribe(): void { this.reaction.dispose(); }
  [Symbol.dispose](): void { this.unsubscribe(); }
}
function subscribeSignal<T>(source: ReadonlySignal<T>, fn: (value: T) => void): Subscription {
  return new SignalSubscription(effect(() => {
    const value = source.value;
    untracked(() => fn(value));
  }));
}
type SignalOptions<T> = Options<T> & { reset?: boolean };
// Only referenced by development expansions. Keep the original call's
// contextual typing, including inferred options and explicit type arguments.
export function signalAt(declaration: string, typeKey: string) {
  // The TIR verifier checks structural rows, including optional members.
  // A literal supplying just one option has no slot for the other one.
  return <T>(value: T, opts?: SignalOptions<T> | { readonly reset: boolean } | { readonly equals: (a: T, b: T) => boolean }): Signal<T> =>
    localSignal(value, opts, declaration, typeKey);
}
export function signal<T>(
  value: T,
  opts?: SignalOptions<T> | { readonly reset: boolean } | { readonly equals: (a: T, b: T) => boolean },
): Signal<T> {
  if (atCaller) return signalMacro(value, opts) as Signal<T>;
  return new Cell(value, (opts as SignalOptions<T> | undefined)?.equals);
}
function localSignal<T>(value: T, opts: SignalOptions<T> | undefined, declaration: string, typeKey: string): Signal<T> {
  const scope = Scope.current();
  if (!scope?.tree || scope.path === undefined) return new Cell(value, opts?.equals);
  const cell = scope.tree.take(scope.path, declaration, typeKey, opts?.reset === true, () => new Cell(value, opts?.equals));
  cell.equals = opts?.equals;
  return cell;
}
/** `opts` also takes the `{ readonly equals }` row the @cached macro passes (the TIR verifier checks rows member for member). */
export function computed<T>(fn: (prev: T | undefined) => T, opts?: Options<T> | { readonly equals: (a: T, b: T) => boolean }): ReadonlySignal<T> { return new Memo(fn, opts?.equals); }
/** The first run. When it throws, the caller never gets the reaction, so it does not stay alive. */
function start(reaction: Reaction): void {
  try { batch(() => reaction.execute(true)); }
  catch (error) {
    try { reaction.dispose(); } catch { /* the first error is the one to report */ }
    throw error;
  }
}
export function effect(fn: () => void): Effect {
  if (atCaller) return effectMacro(fn) as Effect;
  const reaction = new Reaction(fn);
  if (owner !== undefined) reaction.parentRegistration = owner.register(() => reaction.dispose());
  start(reaction);
  return reaction;
}
/**
 * `effect(fn)` for bindings (the zero-dependency short-circuit): when the first run reads no reactive source and registers
 * no cleanup, nothing can ever rerun it, so no reaction outlives the call and the owner keeps no registration for it.
 */
export function bindingEffect(fn: () => void): void {
  const reaction = new Reaction(fn);
  start(reaction);
  if (reaction.disposed || reaction.deps === undefined && reaction.registrations === undefined) return;
  if (owner !== undefined) reaction.parentRegistration = owner.register(() => reaction.dispose());
}
// Probe in the binding's own tracking context. Static reads never subscribe their consumers.
export function lazyMemo<T>(read: () => T): () => T {
  let value: T;
  let cell: Signal<T> | undefined;
  bindingEffect(() => {
    value = read();
    if (cell) cell.value = value;
    else if (activeSub?.deps) cell = new Cell(value, undefined);
  });
  const source = cell;
  return source ? () => source.value : () => value;
}
export function scope(opts?: { onError?: (error: unknown) => void }): Scope { return new Scope(opts); }
// Preserve TypeScript's void callback compatibility (e.g. () => map.delete(key)).
export function defer(fn: () => void): void;
export function defer(fn: (() => void | PromiseLike<void>) | Disposable | AsyncDisposable): void;
export function defer(fn: (() => void | PromiseLike<void>) | Disposable | AsyncDisposable): void {
  if (owner === undefined) throw new Error('defer requires an active owner');
  if (typeof fn === 'function') owner.register(fn);
  else if (typeof (fn as AsyncDisposable)[Symbol.asyncDispose] === 'function') {
    if (!(owner instanceof Scope)) throw new Error('Async cleanup is not allowed in an effect');
    owner.register(() => (fn as AsyncDisposable)[Symbol.asyncDispose]());
  } else owner.register(() => (fn as Disposable)[Symbol.dispose]());
}
/** Whether a read here would be tracked (inside an effect or computed, outside `untracked`). */
export function tracking(): boolean { return activeSub !== undefined; }
export function untracked<T>(fn: () => T): T {
  const prev = activeSub, prevProbing = probing;
  activeSub = undefined;
  probing = false;
  try { return fn(); } finally { activeSub = prev; probing = prevProbing; }
}
/** Evaluate a static mount-time prop without subscribing, reporting whether it read any reactive signal outside `untracked`. */
export function readStatic<T>(fn: () => T): { readonly value: T; readonly tracked: boolean } {
  const prevSub = activeSub, prevProbing = probing, prevProbed = probed;
  activeSub = undefined;
  probing = true;
  probed = false;
  try { return { value: fn(), tracked: probed }; }
  finally { activeSub = prevSub; probing = prevProbing; probed = prevProbed; }
}
export function batch<T>(fn: () => T): T {
  ++batchDepth;
  let returned = false;
  try { const result = fn(); returned = true; return result; }
  finally {
    --batchDepth;
    if (returned) flush();
    // The callback's error is the one thrown: a failing effect on the way out is reported, not put in its place.
    else try { flush(); } catch (error) { console.error(error); }
  }
}
// Internal collection bridge: no public entry point re-exports these helpers.
/** Runs `dispose` with the current owner; the result takes that back. */
export function own(dispose: () => void): () => void {
  const by = owner, entry = by?.register(dispose);
  return () => { if (entry !== undefined) by!.unregister(entry); };
}
export function dispatch(fn: () => void, source?: EventSource): void {
  const job = new EventJob(fn, owner, source);
  if (eventTail === undefined) eventHead = job;
  else eventTail.next = job;
  eventTail = job;
}
function flush(): void {
  if (batchDepth > 0 || flushing) return;
  flushing = true;
  ++epoch;
  // Each task queued before this flush is its own round: a batch of a thousand changes is not a loop. Tasks made while
  // flushing share a round, so effect → collection → effect is still caught.
  let waiting = eventTail;
  try {
    while (queue.length > 0 || eventHead !== undefined || orphans.size > 0) {
      if (queue.length > 0) {
        const reaction = dequeue();
        reaction.queued = false;
        if (reaction.disposed) continue;
        let ancestor = reaction.ownerParent;
        while (ancestor && !(ancestor instanceof Scope && ancestor.hold(reaction))) ancestor = ancestor.ownerParent;
        if (ancestor) continue;
        try {
          reaction.pending = false;
          if (!changed(reaction)) continue;
          if (reaction.lastEpoch !== epoch) { reaction.lastEpoch = epoch; reaction.reruns = 0; }
          if (++reaction.reruns > 100) {
            reaction.dispose();
            throw new Error('Reactive effect exceeded 100 reruns per flush');
          }
          reaction.execute();
        } catch (error) { routeError(reaction, error); }
      } else if (eventHead !== undefined) {
        const job = eventHead;
        eventHead = job.next;
        if (eventHead === undefined) eventTail = undefined;
        if (waiting !== undefined) { ++epoch; if (job === waiting) waiting = undefined; }
        try {
          const s = job.source;
          if (s !== undefined) {
            if (s.lastEpoch !== epoch) { s.lastEpoch = epoch; s.reruns = 0; }
            if (++s.reruns > 100) {
              s.unsubscribe();
              throw new Error('Reactive effect exceeded 100 reruns per flush');
            }
          }
          untracked(job.fn);
        } catch (error) { routeError(job.context, error); }
      } else {
        const asyncDeps = new Map<ReactiveNode, boolean>();
        while (orphans.size > 0 && queue.length === 0 && eventHead === undefined) {
          const pending = Array.from(orphans);
          orphans.clear();
          for (const node of pending) if (node.subs === undefined) node.unobserved(asyncDeps);
        }
      }
    }
  } finally { flushing = false; }
  if (hasError) {
    const error = firstError;
    firstError = undefined;
    hasError = false;
    throw error;
  }
}

// Internal async bridge. Defer observer-loss checks until dependency rebuilding
// finishes, so an effect rerun does not cancel a request it still reads.
class Observation extends ReactiveNode {
  constructor(readonly onEmpty: () => void) { super(); }
  override unobserved(asyncDeps: Map<ReactiveNode, boolean>): void {
    asyncDeps.clear(); // Abort callbacks can read and rebuild dependencies.
    this.onEmpty();
  }
}
export class AsyncDriver {
  private readonly node: Observation;
  private readonly reaction: Reaction;
  private started = false;
  private dead = false;
  constructor(run: () => void, stop: () => void) {
    this.node = new Observation(() => {
      this.started = false;
      clearDeps(this.reaction);
      stop();
    });
    this.reaction = new Reaction(run);
  }
  read(): void {
    batch(() => {
      if (!this.dead && (!this.started || (this.reaction.pending && changed(this.reaction)))) this.execute();
      track(this.node);
    });
  }
  private execute(): void { this.started = true; this.reaction.execute(); }
  refresh(): void { if (!this.dead) batch(() => this.execute()); }
  notify(): void { ++this.node.version; ++writes; propagate(this.node); flush(); }
  dispose(): void { this.dead = true; this.reaction.dispose(); }
}
