// Size observation in the shape of the DOM ResizeObserver; targets are node handles (refs).
// After each frame's layout (frameOf in app.ts) observed nodes are checked: if the observed box (content box by default, or border box) differs from the last report, one entry is recorded; each observer
// gets one callback (in observer creation order, entries in observe order), all in one batch. If a callback ran, layout and check again, at most 4 passes, the rest next frame
// (browsers limit the loop by depth and report an error; this counts passes). The first frame after observe always reports (as browsers do: the initial last reported size is -1).
// Deleted nodes are no longer observed (no 0 × 0 report; in the DOM an element removed from the document reports 0 × 0 once). No reports without run.
// Node runs this same code.
import { guard } from '../../runtime/callbacks.js';
import { currentOwner } from '../../signals/core.js';
import { getNativeSession, type NativeWindowSession } from "../native/native.js";
import * as D from "../native/session.js";

/** Size of one box (DOM ResizeObserverSize; horizontal text: inlineSize = width, blockSize = height). */
export interface ResizeObserverSize {
  readonly inlineSize: number;
  readonly blockSize: number;
}

/** Position and size of the content box within the node (DOM DOMRectReadOnly: x / y are the offsets inside the border of left and top padding; as in the DOM, the padding). */
export interface ResizeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

/** One observation (DOM ResizeObserverEntry). */
export interface ResizeObserverEntry {
  readonly target: number;
  readonly contentRect: ResizeRect;
  readonly contentBoxSize: ResizeObserverSize[];
  readonly borderBoxSize: ResizeObserverSize[];
}

/** Options of observe: box is "content-box" (default) or "border-box" (which box must change to report). */
export interface ResizeObserverOptions {
  box?: string;
}

// State of one observer (the class fields are private: internal names stay out of the public declarations)
export class ObserverState {
  readonly by = currentOwner();
  owner: NativeWindowSession | undefined;
  id = 0;
  constructor(
    readonly cb: (entries: ResizeObserverEntry[], observer: ResizeObserver) => void,
    readonly self: ResizeObserver,
  ) {}
  get active(): boolean { return this.owner?.observers.get(this.id) === this; }
  /** The session keeps an observer (and its callback) while it observes something. */
  keep(on: boolean): void { if (on) this.owner!.observers.set(this.id, this); else this.owner!.observers.delete(this.id); }
}

export class ResizeObserver {
  #s: ObserverState;

  constructor(callback: (entries: ResizeObserverEntry[], observer: ResizeObserver) => void) {
    if (typeof callback !== "function") throw new TypeError("ResizeObserver: the callback must be a function");
    this.#s = new ObserverState(callback, this);
  }

  /** Starts observing a node (restarts if already observed: reports again next frame). */
  observe(target: number, options?: ResizeObserverOptions): void {
    if (!D.isValid(target)) throw new TypeError("ResizeObserver.observe: not a live node");
    const box = options === undefined || options.box === undefined ? "content-box" : options.box!;
    if (box !== "content-box" && box !== "border-box") throw new TypeError("ResizeObserver.observe: box must be \"content-box\" or \"border-box\"");
    const st = this.#s, session = getNativeSession();
    if (st.owner !== session) {
      if (st.owner && !st.owner.disposed) throw new Error("ResizeObserver belongs to another session");
      st.owner = session;
      st.id = ++session.lastObserver;
    }
    session.handleHost.observeResize(st.id, target, box === "border-box");
    st.keep(true);
  }

  /** Stops observing this node. */
  unobserve(target: number): void {
    const st = this.#s;
    if (st.active && target !== 0 && st.owner && !st.owner.disposed) st.keep(st.owner.handleHost.unobserveResize(st.id, target));
  }

  /** Stops observing all nodes. */
  disconnect(): void {
    const st = this.#s;
    if (st.active && st.owner && !st.owner.disposed) st.keep(st.owner.handleHost.unobserveResize(st.id, 0));
  }
}

function sizeOf(w: number, h: number): ResizeObserverSize[] {
  return [{ inlineSize: w, blockSize: h }];
}

/** After layout: reports changes (returns true if any callback ran). */
export function deliverResizeObservations(): boolean {
  const list = getNativeSession().observers;
  if (list.size === 0) return false;
  let ran = false;
  const snapshot = [...list.values()].sort((a, b) => a.id - b.id); // one that observes again keeps its turn
  for (const st of snapshot) {
    if (!st.active) continue;
    const rows = st.owner!.compositor.resizeEntries(st.id);
    if (!rows.length) continue;
    if (rows[0] === 0) { st.keep(false); continue; }
    const entries: ResizeObserverEntry[] = [];
    for (let i = 0; i < rows.length; i += 7) {
      const n = rows[i]!, pl = rows[i+1]!, pt = rows[i+2]!;
      const cw = rows[i+3]!, ch = rows[i+4]!, bw = rows[i+5]!, bh = rows[i+6]!;
      entries.push({
        target: n,
        contentRect: { x: pl, y: pt, width: cw, height: ch, top: pt, left: pl, right: pl + cw, bottom: pt + ch },
        contentBoxSize: sizeOf(cw, ch),
        borderBoxSize: sizeOf(bw, bh),
      });
    }
    if (entries.length > 0) {
      ran = true;
      guard(() => st.cb(entries, st.self), st.by);
    }
  }
  return ran;
}
