import { webAtoms } from './web-classes.js';

/** `touch-target` in a browser, by the rule of the native engine (crates/lapis/src/ui/hit_test.rs, `touch_test`): the browser's hit test
 *  decides; where it gives only the background of touch targets, the nearest one whose enlarged box has the point takes the touch.
 *  The target gets copies of the events (so a link is followed and a form is sent), the background none. */
interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
interface TouchElement {
  readonly parentNode: TouchElement | null;
  getBoundingClientRect(): Box;
  contains(other: TouchElement | null): boolean;
  closest(selector: string): TouchElement | null;
  querySelectorAll(selector: string): Iterable<TouchElement>;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  dispatchEvent(event: Event): boolean;
}
interface TouchEventLike extends Event { readonly pointerType?: string; readonly pointerId?: number; readonly isPrimary?: boolean; readonly clientX: number; readonly clientY: number }
interface TouchStyle { readonly overflowX: string; readonly overflowY: string; readonly pointerEvents: string; readonly visibility: string; readonly clipPath: string; getPropertyValue(name: string): string }
interface TouchDocument {
  addEventListener?(name: string, fn: (event: never) => void, options?: { capture?: boolean }): void;
  removeEventListener?(name: string, fn: (event: never) => void, options?: { capture?: boolean }): void;
}
type StyleOf = (element: TouchElement) => TouchStyle;

const outside = (at: number, from: number, to: number): number => Math.max(from - at, at - to, 0);

/** The touch target that takes a touch at (x, y) from `hit`, the element there; undefined: `hit` keeps it. */
export function touchTarget(hit: TouchElement, x: number, y: number, styleOf: StyleOf): TouchElement | undefined {
  const selector = webAtoms('touch-target').map(name => '.' + CSS.escape(name)).join();
  if (selector === '') return undefined;
  let best: TouchElement | undefined, least = Infinity;
  // Document order: of two that are as near, the later one.
  for (const element of hit.querySelectorAll(selector)) {
    const box = element.getBoundingClientRect(), style = styleOf(element), min = parseFloat(style.getPropertyValue('--lapis-touch-min')) || 0;
    const dx = outside(x, box.left, box.right), dy = outside(y, box.top, box.bottom), distance = Math.hypot(dx, dy);
    const reach = (size: number): number => Math.max(0, (min - size) / 2);
    if (min <= 0 || distance > least || dx > reach(box.right - box.left) || dy > reach(box.bottom - box.top)) continue;
    if (style.pointerEvents === 'none' || style.visibility !== 'visible' || element.closest('[inert]') !== null || clipped(element, hit, x, y, styleOf)) continue;
    // In its box and not what the browser hit: a clip path has cut the point away. The room around the box stays.
    if (distance === 0 && cut(element, hit, styleOf)) continue;
    best = element; least = distance;
  }
  return best;
}
function cut(element: TouchElement, hit: TouchElement, styleOf: StyleOf): boolean {
  for (let n: TouchElement | null = element; n !== null && n !== hit; n = n.parentNode) if (styleOf(n).clipPath !== 'none') return true;
  return false;
}
function clipped(element: TouchElement, hit: TouchElement, x: number, y: number, styleOf: StyleOf): boolean {
  for (let n = element.parentNode; n !== null && n !== hit; n = n.parentNode) {
    const style = styleOf(n), box = n.getBoundingClientRect();
    if ((style.overflowX !== 'visible' || style.overflowY !== 'visible') && (outside(x, box.left, box.right) > 0 || outside(y, box.top, box.bottom) > 0)) return true;
  }
  return false;
}

/** Sends the touches of a document to their touch targets; returns what stops it. */
export function watchTouches(doc: TouchDocument, styleOf: StyleOf): () => void {
  /** Pointers whose touch went to a target, and which; the last one stays for its click. */
  const sent = new Map<number, TouchElement>();
  const copies = new WeakSet<Event>();
  const later = ['pointermove', 'pointerup', 'pointercancel', 'click'] as const;
  const send = (event: TouchEventLike, to: TouchElement): void => {
    event.stopImmediatePropagation();
    const copy = new (event.constructor as new (type: string, init: Event) => Event)(event.type, event);
    copies.add(copy);
    if (!to.dispatchEvent(copy)) event.preventDefault();
  };
  const follow = (event: TouchEventLike): void => {
    if (copies.has(event)) return;
    // A browser that has mouse events for clicks does not say which pointer it was.
    const id = event.pointerId ?? [...sent.keys()].at(-1), to = id === undefined ? undefined : sent.get(id);
    if (to === undefined) return;
    if (event.type !== 'pointermove') to.removeAttribute('data-active');
    if (event.type === 'pointercancel' || event.type === 'click') forget(id!);
    // Once the target has captured the pointer, the browser itself sends it there.
    if (!to.contains(event.target as unknown as TouchElement)) send(event, to);
  };
  const forget = (id: number): void => {
    sent.delete(id);
    if (sent.size === 0) for (const kind of later) doc.removeEventListener?.(kind, follow, { capture: true });
  };
  const down = (event: TouchEventLike): void => {
    if (copies.has(event)) return;
    // A touch that ended without a click.
    if (event.isPrimary !== false) for (const id of [...sent.keys()]) forget(id);
    if (event.pointerType !== 'touch') return;
    const to = touchTarget(event.target as unknown as TouchElement, event.clientX, event.clientY, styleOf);
    if (to === undefined) return;
    if (sent.size === 0) for (const kind of later) doc.addEventListener?.(kind, follow, { capture: true });
    sent.set(event.pointerId!, to);
    to.setAttribute('data-active', '');
    send(event, to);
  };
  doc.addEventListener?.('pointerdown', down, { capture: true });
  return () => {
    for (const id of [...sent.keys()]) forget(id);
    doc.removeEventListener?.('pointerdown', down, { capture: true });
  };
}
