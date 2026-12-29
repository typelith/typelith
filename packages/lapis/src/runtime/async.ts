import { Scope, scope, signal, effect, defer } from '../signals/index.js';
import type { AsyncComputed, ReadonlySignal, Signal } from '../signals/index.js';
import { RenderView, Region, Place, mount } from './runtime.js';
import type { ExitMode } from './runtime.js';
import type { Child } from '../types.js';

/** `children` mounts once, on the first value; later values update `value` in place (the subtree keeps its nodes, scroll and focus). */
export interface AwaitProps<T> {
  of: PromiseLike<T> | AsyncComputed<T>; pending?: Child; catch?: (error: unknown) => Child;
  children: (value: ReadonlySignal<T>, pending: ReadonlySignal<boolean>) => Child; exitMode?: ExitMode;
}
interface Boundary { add(): () => void }
const boundaries = new WeakMap<Scope, Boundary>();
function nearest(): Boundary | undefined {
  for (let owner = Scope.current(); owner; owner = owner.parent) {
    const boundary = boundaries.get(owner); if (boundary) return boundary;
  }
  return undefined;
}
class AwaitView<T> extends RenderView {
  constructor(readonly props: AwaitProps<T>) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner = Scope.current()!, region = new Region(place, owner, this.props.exitMode ?? 'sync');
    const pending = signal(true);
    const state = signal<{ kind: 'pending' } | { kind: 'ready'; value: T } | { kind: 'error'; error: unknown }>({ kind: 'pending' });
    let generation = 0, shown = false, settled = false, mounted = false;
    let request: Promise<T> | undefined;
    let value: Signal<T> | undefined, unwanted: (() => void) | undefined;
    // An own `pending` view opts out of the nearest Suspense; a prop that is present but undefined (a JSX getter) does not.
    const done = this.props.pending !== undefined ? undefined : nearest()?.add();
    const complete = (): void => { if (!settled) { settled = true; done?.(); } };
    const track = (work: Promise<T> | undefined): void => {
      const version = ++generation;
      unwanted?.();
      request = work;
      unwanted = work && place.renderer.track(work.then(value => {
        if (version === generation) state.value = { kind: 'ready', value };
      }, error => {
        if (version === generation) state.value = { kind: 'error', error };
      }));
    };
    defer(() => { track(undefined); complete(); });
    effect(() => {
      const current = state.value;
      pending.value = current.kind === 'pending';
      if (current.kind === 'ready') {
        shown = true;
        if (value === undefined) value = signal(current.value); else value.value = current.value;
        const own = value;
        if (!mounted) { mounted = true; region.show(() => this.props.children(own, pending)); }
        complete();
      } else if (current.kind === 'error') {
        mounted = shown = false;
        try {
          if (!this.props.catch) throw current.error;
          region.show(() => this.props.catch!(current.error));
        } finally { complete(); }
      } else if (!shown) region.show(() => this.props.pending);
    });
    effect(() => {
      // A source made inside the tag is a new one at each reading, so `of` is read here only: again when what it reads changes, and
      // not when the source goes on. This effect owns the source; a source that is replaced ends its request.
      const given = this.props.of;
      effect(() => {
        // Read `state` rather than test it with `in`: natively `in` sees own properties only, and this is a class getter.
        const source = given as AsyncComputed<T>, status = source.state;
        if (status !== undefined) {
          // A tracked request delivers its result outside the producer's notification batch.
          if (request && status !== 'idle' && source.promise === request) return;
          track(status === 'pending' ? source.promise : undefined);
          if (status === 'ready') { state.value = { kind: 'ready', value: source.value! }; return; }
          if (status === 'error') { state.value = { kind: 'error', error: source.error }; return; }
        } else track(Promise.resolve(given as PromiseLike<T>));
        state.value = { kind: 'pending' };
      });
    });
  }
}
export const Await: <T>(props: AwaitProps<T>) => Child = ((props: AwaitProps<unknown>): Child => new AwaitView(props)) as <T>(props: AwaitProps<T>) => Child;
class SuspenseView extends RenderView {
  constructor(readonly props: { fallback: Child; children: Child }) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner = scope(), region = new Region(place, Scope.current()!);
    const staging = place.host.createElement('view');
    let count = 0, built = false, revealed = false, alive = true;
    let release: () => void = () => {};
    const reveal = (): void => {
      if (!built || count || revealed || !alive) return;
      revealed = true;
      region.clear();
      place.renderer.transaction(() => {
        for (const child of place.host.children(staging)) place.host.insert(place.parent, child, region.end);
        place.renderer.relocate(staging, place.parent);
        release();
      });
    };
    owner.run(() => {
      place.renderer.own(staging, true);
      defer(() => { alive = false; boundaries.delete(owner); });
      boundaries.set(owner, { add: () => { count++; let active = true; return () => { if (active) { active = false; count--; reveal(); } }; } });
      release = place.renderer.stage(owner, () => mount(this.props.children, new Place(place.renderer, staging, null)));
      // Stop reveal before child cleanup decrements the pending count.
      defer(() => { alive = false; });
    });
    built = true;
    if (count) region.show(() => this.props.fallback);
    reveal();
  }
}
export function Suspense(props: { fallback: Child; children: Child }): Child { return new SuspenseView(props); }
