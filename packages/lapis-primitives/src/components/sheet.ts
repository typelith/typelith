/**
 * Sheet: a Dialog that slides in from an edge and is dragged closed, following vaul's first-order API without
 * React. Sheet is Dialog's state (open / defaultOpen / onOpenChange / modal) plus `direction`, `snapPoints` and `dismissible`; the
 * parts are Dialog's, and Sheet.Popup adds the drag:
 * - a press on the content (not on a scrolled-down scroll view inside it: that scroll keeps the gesture until it is back at its start)
 *   drags it along `direction`; the offset is the content's translate (data-dragging while it moves);
 * - on release it settles on the nearest snap point (fractions of the content's size that stay visible, default [1]) or closes when
 *   dragged past the last one by more than `closeThreshold` (default 0.25) of the size or flung (≥ 0.5 px/ms) towards the edge;
 * - `onDrag(progress)` reports 0 (closed) … 1 (fully open) while dragging, for scaling the background (the app's own element).
 */
import { ResizeObserver, createContext, drag, exit, type Child, type Element, type PointerEvent } from '@lapisui/core';
import { elementChildren, motionValue } from '@lapisui/core/bridge';
import { batch, defer, effect, signal } from '@lapisui/core/signals';
import { Dialog, closeDialog, dialogContent } from './dialog.js';
import type { DialogContentProps, DialogProps } from './dialog.js';
import { currentHost, later } from './shared.js';

export type SheetDirection = 'bottom' | 'top' | 'left' | 'right';
export interface SheetProgress {
  get(): number;
  peek(): number;
  subscribe(fn: (value: number) => void): import('@lapisui/core/signals').Subscription;
}
export interface SheetProps extends DialogProps {
  direction?: SheetDirection;
  /** Visible fractions of the content to settle on, ascending, each in (0, 1] (default [1]). */
  snapPoints?: readonly number[];
  activeSnapPoint?: number; onActiveSnapPointChange?: (snap: number) => void;
  /** false: dragging and outside presses do not close it (default true). */
  dismissible?: boolean;
  closeThreshold?: number;
  progress?: (value: SheetProgress) => void;
  onDrag?: (progress: number) => void;
}
export type SheetContentProps = DialogContentProps;
class SheetState {
  readonly progress = motionValue(0);
  readonly offset = signal(0);
  readonly translation = motionValue(0);
  readonly dragging = signal(false);
  readonly snap = signal(1);
  private readonly width = signal(0);
  private readonly height = signal(0);
  /** Dragged out: it stays out while it leaves. */
  leaving = false;
  /** Its content has been closed once: opening again starts at the largest snap point, however it was closed or opened. */
  closed = false;
  reopen(): void { this.leaving = false; this.choose(this.snaps[this.snaps.length - 1]!); }
  constructor(readonly props: SheetProps) {
    const snaps = this.snaps;
    for (let i = 0; i < snaps.length; i++) {
      const v = snaps[i]!;
      if (!(v > 0 && v <= 1) || (i > 0 && v <= snaps[i - 1]!)) throw new RangeError('Sheet snapPoints must ascend within (0, 1]');
    }
    this.snap.value = props.activeSnapPoint ?? snaps[snaps.length - 1]!;
  }
  /** The content's size along the drag; 0 until it is laid out. */
  get size(): number { return this.horizontal ? this.width.value : this.height.value; }
  measured(width: number, height: number): void { batch(() => { this.width.value = width; this.height.value = height; }); }
  /** Where the active snap point has it. */
  get hidden(): number { return (1 - this.active) * this.size; }
  /** At rest it stands there, whatever changed: the snap point, the direction, its size. */
  place(): void {
    const hidden = this.hidden, active = this.active, at = this.sign * hidden;
    if (this.leaving || this.dragging.peek()) return;
    this.offset.value = hidden;
    this.translation.jump(at);
    this.progress.jump(active);
  }
  report(value: number): void {
    this.progress.jump(value);
    this.props.onDrag?.(value);
  }
  get direction(): SheetDirection { return this.props.direction ?? 'bottom'; }
  get snaps(): readonly number[] { return this.props.snapPoints ?? [1]; }
  get active(): number { return this.props.activeSnapPoint ?? this.snap.value; }
  /** +1 when closing moves along the positive axis (bottom, right). */
  get sign(): number { return this.direction === 'bottom' || this.direction === 'right' ? 1 : -1; }
  get horizontal(): boolean { return this.direction === 'left' || this.direction === 'right'; }
  choose(snap: number): void { if (this.props.activeSnapPoint === undefined) this.snap.value = snap; this.props.onActiveSnapPointChange?.(snap); }
}
const SheetContext = createContext<SheetState | undefined>(undefined);
export function Sheet(p: SheetProps): Child {
  const s = new SheetState(p);
  p.progress?.(s.progress);
  const dialog: DialogProps = {
    get open() { return p.open; }, get defaultOpen() { return p.defaultOpen; }, get modal() { return p.modal; },
    onOpenChange: open => p.onOpenChange?.(open),
    get children() { return SheetContext.Provider({ value: s, get children() { return p.children; } }); },
  };
  return Dialog(dialog);
}
/** Where a drag settles (a snap point) or undefined to close. `moved` is how far it was dragged towards closing (a fraction of the size),
 *  `velocity` the release speed towards closing (px/ms). A fling moves one snap point (closing from the lowest); otherwise it closes once
 *  less than `lowest - closeThreshold` stays visible, else settles on the nearest snap point. */
export function settle(snaps: readonly number[], active: number, moved: number, velocity: number, closeThreshold: number, dismissible: boolean): number | undefined {
  const visible = active - moved, lowest = snaps[0]!, highest = snaps[snaps.length - 1]!;
  if (velocity >= 0.5) {
    let below: number | undefined;
    for (const snap of snaps) if (snap < active - 1e-9) below = snap;
    return below ?? (dismissible ? undefined : lowest);
  }
  if (velocity <= -0.5) { for (const snap of snaps) if (snap > active + 1e-9) return snap; return highest; }
  if (dismissible && visible < lowest - closeThreshold) return undefined;
  let best = lowest;
  for (const snap of snaps) if (Math.abs(snap - visible) < Math.abs(best - visible)) best = snap;
  return best;
}
/** A scroll view inside the content, around the press, that is scrolled away from its start keeps the gesture. */
function scrolledInside(target: Element | null, content: Element, s: SheetState): boolean {
  if (target === null) return false;

  const visit = (element: Element): boolean => {
    if (element !== content && element.contains(target)) {
      const scroll = s.horizontal ? (element as unknown as { scrollLeft?: number }).scrollLeft : (element as unknown as { scrollTop?: number }).scrollTop;
      if (scroll !== undefined && scroll > 0) return true;
    }
    for (const child of elementChildren(element)) if (child.contains(target) && visit(child)) return true;
    return false;
  };
  return visit(content);
}
function Content(p: SheetContentProps): Child {
  return later(() => content(p));
}
function content(p: SheetContentProps): Child {
  const s = SheetContext.value;
  if (s === undefined) throw new Error('Sheet.Popup must be inside <Sheet>');
  const host = currentHost(), closeSheet = closeDialog('Sheet.Popup');
  let start = 0, pointer = -1, last = 0, lastTime = 0, velocity = 0;
  s.leaving = false; s.measured(0, 0);
  if (s.closed) s.reopen();
  effect(() => s.place());
  defer(() => { s.closed = true; s.progress.jump(0); });
  const measure = (element: Element): void => {
    const { width, height } = element.getBoundingClientRect();
    s.measured(width, height);
  };
  const translation = s.translation;
  const nativeDrawer = translation.vid !== 0;
  const coordinate = (e: PointerEvent): number => s.horizontal ? e.clientX : e.clientY;
  const down = (e: PointerEvent<Element>): void => {
    const content = e.currentTarget;
    if (nativeDrawer) return;
    if (scrolledInside(e.target, content, s)) return;
    measure(content);
    // no capture yet: on the Web the click of a captured pointer goes to the capturing element, not to the button under it
    pointer = e.pointerId; start = coordinate(e); last = start; lastTime = host.now(); velocity = 0;
  };
  const move = (e: PointerEvent<Element>): void => {
    if (e.pointerId !== pointer) return;
    const at = coordinate(e), now = host.now(), delta = (at - start) * s.sign;
    if (now > lastTime) { velocity = (at - last) * s.sign / (now - lastTime); last = at; lastTime = now; }
    if (!s.dragging.peek()) {
      if (Math.abs(delta) < 4) return;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const hidden = s.hidden, size = s.size || 1;
    // Towards closing it follows the pointer; past the largest snap it resists (a quarter of the overshoot).
    const offset = delta >= 0 ? delta : delta < -hidden ? -hidden + (delta + hidden) / 4 : delta;
    s.dragging.value = true; s.offset.value = hidden + offset;
    s.report(Math.max(0, Math.min(1, 1 - s.offset.peek() / size)));
  };
  const up = (e: PointerEvent<Element>): void => {
    if (e.pointerId !== pointer) return;
    pointer = -1;
    e.currentTarget.releasePointerCapture(e.pointerId);
    if (!s.dragging.peek()) return;
    if (e.type === 'pointercancel') {
      s.dragging.value = false;
      s.place();
      s.report(s.active);
      return;
    }
    // held still before the release: no fling
    finish(s.offset.peek(), host.now() - lastTime > 100 ? 0 : velocity);
  };
  const finish = (offset: number, speed: number): void => {
    s.dragging.value = false;
    const size = s.size || 1;
    const moved = offset / size - (1 - s.active);
    const target = settle(s.snaps, s.active, moved, speed, s.props.closeThreshold ?? 0.25, s.props.dismissible !== false);
    if (target === undefined) {
      closeSheet();
      if (s.props.open !== true) { s.leaving = true; s.offset.value = size; s.report(0); return; }
    } else s.choose(target);
    s.place();
    s.report(s.active);
  };
  return dialogContent(p, 'Sheet.Popup', {
    use: [element => {
      const observer = new ResizeObserver(() => measure(element));
      observer.observe(element); defer(() => observer.disconnect());
    }, exit(() => {}, { onCancel: () => { s.reopen(); s.place(); } }), ...nativeDrawer ? [(element: Element) => {
      drag({
        drawer: true, axis: s.horizontal ? 'x' : 'y',
        x: s.horizontal ? translation : undefined, y: s.horizontal ? undefined : translation,
        constraints: s.horizontal ? (s.sign > 0 ? { left: 0 } : { right: 0 }) : (s.sign > 0 ? { top: 0 } : { bottom: 0 }),
        momentum: false, elastic: false,
        onStart: () => {
          measure(element);
          s.dragging.value = true;
        },
        onEnd: state => {
          if (state.canceled) {
            s.dragging.value = false;
            s.place();
            s.report(s.active);
            return;
          }
          finish(s.sign * translation.get(), s.sign * (s.horizontal ? state.vx : state.vy));
        },
      })(element);
      {
        const sub = translation.subscribe(value => {
          if (s.dragging.peek()) s.report(Math.max(0, Math.min(1, 1 - s.sign * value / (s.size || 1))));
        });
        defer(() => sub.unsubscribe());
      }
    }] : []],
    sheet: { direction: () => s.direction, dragging: () => s.dragging.value ? '' : undefined, snap: () => s.active },
    onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up,
    // left before it became a drag (and so was never captured): a later hover must not drag
    onPointerLeave: (e: PointerEvent<Element>) => { if (e.pointerId === pointer && !s.dragging.peek()) pointer = -1; },
    style: () => nativeDrawer ? (s.horizontal ? { translateX: translation } : { translateY: translation }) : s.horizontal ? { translateX: s.offset.value * s.sign } : { translateY: s.offset.value * s.sign },
    dismissible: () => s.props.dismissible !== false,
  });
}
Sheet.Trigger = Dialog.Trigger;
Sheet.Popup = Content;
Sheet.Portal = Dialog.Portal;
Sheet.Backdrop = Dialog.Backdrop;
Sheet.Title = Dialog.Title;
Sheet.Description = Dialog.Description;
Sheet.Close = Dialog.Close;
