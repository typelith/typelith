// Anchored overlays on the UI thread: the side each one is on, and targets that are rectangles. T0 (anchor.rs) places them; it
// reports a side only when it changes (CompositorEventKind::AnchorSide). Until its first report the current layout gives the side, with the
// same function, so the first frame is already styled for it.
import { getNativeHost, getNativeSession } from '../native/native.js';
import * as D from '../native/session.js';
import type { AnchorPlacement } from '../protocol/contract.js';

type Side = AnchorPlacement['side'];
/** Side codes of anchor.rs. */
const SIDES: readonly Side[] = ['bottom', 'top', 'right', 'left'];

export class NativeAnchor {
  /** T0 has not reported since the anchor was set. */
  private pending = true;
  /** A scene with this anchor was laid out, so a report can be about it. */
  private laidOut = false;
  /** `aim` sends a rectangle target again when it moved. */
  constructor(private side: Side, private readonly onSide: (side: Side) => void, private readonly aim: (() => void) | undefined, private readonly fit: boolean) {}
  private set(code: number): boolean {
    const side = SIDES[code];
    if (side === undefined || side === this.side) return false;
    this.side = side;
    this.onSide(side);
    return true;
  }
  settle(node: number, first: boolean): boolean {
    if (this.aim !== undefined) this.aim();
    this.laidOut = true;
    const limited = this.fit && getNativeHost().fitAnchor(node, first);
    return this.pending && this.set(getNativeHost().anchoredSide(node)) || limited;
  }
  report(code: number): void {
    if (!this.laidOut) return;
    this.pending = false;
    this.set(code);
  }
}
/** After a layout (`first`: the frame's first one): update the anchors from it. True when it must run again: the limit of a `fit`
 *  overlay changed or a callback ran. */
export function settleAnchors(first: boolean): boolean {
  const anchors = getNativeSession().anchors;
  if (anchors.size === 0) return false;
  let ran = false;
  for (const [node, anchor] of [...anchors]) if (D.isValid(node) && anchor.settle(node, first)) ran = true;
  return ran;
}
export function anchorSideEvent(node: number, code: number): void {
  if (D.isValid(node)) getNativeSession().anchors.get(node)?.report(code);
}
