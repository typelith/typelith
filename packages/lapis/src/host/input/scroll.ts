// Scroll API: reads the current position of a scroll container and requests scrolling to a position or bringing a node into view.
// Requests are resolved into Animate(ScrollX / ScrollY) by scene generation after the next frame's layout (crates/lapis/src/ui/scroll.rs) and the compositor runs them
// ("smooth" is a curve animation, otherwise it lands this frame); the UI thread only sends intent. Reading returns the target requested this frame, else the position in the presented state table.
// Node handles are refs (`let list!: Node; <view ref={list} class="overflow-y-auto">`). Node runs this same code.
// Every runtime file goes into every program: no module-level variables.
import { getNativeHost } from "../native/native.js";
import * as D from "../native/session.js";

/** Arguments of scrollTo / scrollBy (DOM ScrollToOptions): an axis left out does not move. */
export interface ScrollToOptions {
  top?: number;
  left?: number;
  /** "smooth": an animation on the compositor (300 ms, CSS ease curve); "instant" / "auto" (default): lands next frame. */
  behavior?: string;
}

/** Arguments of scrollIntoView (DOM ScrollIntoViewOptions). */
export interface ScrollIntoViewOptions {
  /** Vertical: "start" (default), "center", "end", "nearest" (no move if already visible). */
  block?: string;
  /** Horizontal: same values, default "nearest". */
  inline?: string;
  behavior?: string;
}

function alignOf(s: string | undefined, dflt: number): number {
  if (s === "start") return 0;
  if (s === "center") return 1;
  if (s === "end") return 2;
  if (s === "nearest") return 3;
  return dflt;
}

/** Current vertical scroll position (px) of a scroll container (element with overflow-*-auto); 0 if not a scroll container or without run. */
export function scrollTop(node: number): number {
  return D.isValid(node) ? getNativeHost().scrollValue(node, 1) : 0;
}

/** Current horizontal scroll position (px). */
export function scrollLeft(node: number): number {
  return D.isValid(node) ? getNativeHost().scrollValue(node, 0) : 0;
}

/** Width / height of the scrollable content (DOM scrollWidth / scrollHeight: content size, at least the box itself; result of the last layout). */
export function scrollWidth(node: number): number {
  return D.contentW(node);
}
export function scrollHeight(node: number): number {
  return D.contentH(node);
}

function request(node: number, opts: ScrollToOptions, rel: boolean): void {
  if (!D.isValid(node)) return;
  let axes = 0;
  if (opts.left !== undefined) axes |= 1;
  if (opts.top !== undefined) axes |= 2;
  if (axes === 0) return;
  const x = opts.left === undefined ? 0 : opts.left;
  const y = opts.top === undefined ? 0 : opts.top;
  getNativeHost().scrollTo(node, x, y, axes, rel, opts.behavior === "smooth");
}

/** How far the container scrolls on an axis (0 = x, 1 = y). */
export function contentLimit(node: number, axis: number): number {
  return Math.max(0, axis === 0 ? D.contentW(node) - D.nodeW(node) : D.contentH(node) - D.nodeH(node));
}

/** Scrolls to (left, top), clamped to the scrollable range (an axis left out does not move). No effect if not a scroll container. */
export function scrollTo(node: number, opts: ScrollToOptions): void {
  request(node, opts, false);
}

/** Scrolls by (left, top) from the current position. */
export function scrollBy(node: number, opts: ScrollToOptions): void {
  request(node, opts, true);
}

/** Scrolls the node into view (padding box) in every ancestor scroll container, using next frame's layout (works for a row just added). */
export function scrollIntoView(node: number, opts?: ScrollIntoViewOptions): void {
  if (!D.isValid(node)) return;
  // without arguments do not create an empty {} (a shape with missing members makes every program carry the by-key member lookup helper)
  if (opts === undefined) {
    getNativeHost().scrollIntoView(node, 0, 3, false);
    return;
  }
  getNativeHost().scrollIntoView(node, alignOf(opts.block, 0), alignOf(opts.inline, 3), opts.behavior === "smooth");
}
