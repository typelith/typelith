/**
 * `hover()`: hover intent on top of the raw pointerenter / pointerleave events. Four steps: `delay` before it
 * opens (a hover group opens its next item at once within `warmupMs` of the last one closing), `leaveDelay` before it closes, an optional
 * safe triangle that keeps it open while the pointer travels from the trigger to the popup, and Escape. Touch pointers never hover; keyboard
 * focus opens it at once (`openOnFocus`). The popup stays open while the pointer is over it (WCAG 1.4.13 hoverable, dismissible,
 * persistent). Returns the open state and two attachments: `trigger` for the element that is hovered, `popup` for what it shows.
 */
import { Window, type Attachment, type Element, type Event, type KeyboardEvent, type PointerEvent } from '@lapisui/core';
import { interaction, tabOrder } from '@lapisui/core/bridge';
import { defer, signal, type ReadonlySignal } from '@lapisui/core/signals';

/** Items of one group (a toolbar's tooltips, a menu bar): after one closes, the next opens without `delay` for `warmupMs`. */
export class HoverGroup {
  closedAt = -Infinity;
  constructor(readonly warmupMs: number) {}
}
export function createHoverGroup(options?: { warmupMs?: number }): HoverGroup { return new HoverGroup(options?.warmupMs ?? 300); }

export interface HoverOptions {
  /** Before it opens, in ms (default 400). */
  delay?: number;
  /** Before it closes once the pointer left the trigger and the popup, in ms (default 150). */
  leaveDelay?: number;
  group?: HoverGroup;
  /** Keep it open while the pointer moves from the trigger towards the popup (default false). */
  safeTriangle?: boolean;
  /** Keyboard focus on the trigger opens it at once (default true). */
  openOnFocus?: boolean;
  /** Escape closes it (default true). */
  dismissOnEscape?: boolean;
}
export interface HoverHandle {
  readonly open: ReadonlySignal<boolean>;
  readonly trigger: Attachment<Element>;
  readonly popup: Attachment<Element>;
  show(): void;
  hide(): void;
}

/**
 * The corridor from a trigger to its popup (the "safe triangle"): after the pointer leaves `trigger`, moves stay inside the triangle from
 * the leaving point to the popup's nearer edge; leaving it calls `exit`. Attached to the trigger.
 */
export function safePolygon(popup: () => Element | undefined, exit: () => void): Attachment<Element> {
  return trigger => {
    const root = Window.root;
    let origin: PointerEvent | undefined;
    const leave = (event: Event): void => { origin = event as PointerEvent; };
    const move = (event: Event): void => {
      const box = popup(), point = event as PointerEvent;
      if (!origin || !box || point.pointerId !== origin.pointerId) return;
      const target = point.target;
      if (target && (trigger.contains(target) || box.contains(target))) { origin = undefined; return; }
      const rect = box.getBoundingClientRect();
      const x = origin.clientX, y = origin.clientY;
      const edge = Math.abs(rect.left - x) < Math.abs(rect.right - x) ? rect.left : rect.right;
      const t = (point.clientX - x) / (edge - x);
      if (t >= 0 && t <= 1 && point.clientY >= y + t * (rect.top - y) - 2 &&
          point.clientY <= y + t * (rect.bottom - y) + 2) return;
      origin = undefined;
      exit();
    };
    trigger.addEventListener('pointerleave', leave);
    root.addEventListener('pointermove', move);
    defer(() => {
      trigger.removeEventListener('pointerleave', leave);
      root.removeEventListener('pointermove', move);
    });
  };
}

export function hover(options?: HoverOptions): HoverHandle {
  const host = interaction(), open = signal(false), group = options?.group;
  const delay = options?.delay ?? 400, leaveDelay = options?.leaveDelay ?? 150, corridor = options?.safeTriangle === true;
  let timer: number | undefined, popupElement: Element | undefined, triggerElement: Element | undefined, entering = false;
  const focusInPopup = (): boolean => { const at = host.focused(); return at !== null && popupElement !== undefined && popupElement.contains(at); };
  const cancel = (): void => { if (timer !== undefined) { host.cancelTimer(timer); timer = undefined; } };
  const set = (value: boolean): void => {
    cancel();
    if (open.peek() === value) return;
    if (!value && group !== undefined) group.closedAt = host.now();
    open.value = value;
  };
  const show = (): void => set(true), hide = (): void => set(false);
  const later = (value: boolean, ms: number): void => {
    cancel();
    if (open.peek() === value) return;
    if (ms <= 0) set(value); else timer = host.timer(() => { timer = undefined; set(value); }, ms);
  };
  const warm = (): boolean => group !== undefined && host.now() - group.closedAt <= group.warmupMs;
  const touch = (event: Event): boolean => (event as PointerEvent).pointerType === 'touch';
  const trigger: Attachment<Element> = element => {
    const enter = (event: Event): void => { if (!touch(event)) later(true, warm() ? 0 : delay); };
    const leave = (event: Event): void => { if (!touch(event) && !(corridor && popupElement !== undefined && open.peek())) later(false, leaveDelay); };
    const focus = (): void => { if (options?.openOnFocus !== false) show(); };
    const blur = (): void => { if (!entering) hide(); };
    const key = (event: Event): void => {
      const e = event as KeyboardEvent;
      if (e.key === 'Escape' && options?.dismissOnEscape !== false && open.peek()) { hide(); e.preventDefault(); return; }
      // Tab goes into what it shows (which is elsewhere in the tree: a portal)
      if (e.key !== 'Tab' || e.shiftKey || !open.peek() || popupElement === undefined) return;
      const first = tabOrder(popupElement)[0];
      if (first === undefined) return;
      e.preventDefault(); entering = true; first.focus(); entering = false;
    };
    triggerElement = element;
    const listeners: [string, (event: Event) => void][] = [['pointerenter', enter], ['pointerleave', leave], ['focus', focus], ['blur', blur], ['keydown', key]];
    for (const [type, fn] of listeners) element.addEventListener(type, fn);
    defer(() => { cancel(); for (const [type, fn] of listeners) element.removeEventListener(type, fn); });
    if (corridor) safePolygon(() => popupElement, () => later(false, leaveDelay))(element);
  };
  const popup: Attachment<Element> = element => {
    popupElement = element;
    const enter = (): void => cancel(), leave = (event: Event): void => { if (!touch(event) && !focusInPopup()) later(false, leaveDelay); };
    // out of its last element focus goes on from the trigger, back out of its first one to the trigger
    const key = (event: Event): void => {
      const e = event as KeyboardEvent, list = tabOrder(element), at = host.focused();
      if (e.key !== 'Tab' || at === null || list.indexOf(at) !== (e.shiftKey ? 0 : list.length - 1)) return;
      if (e.shiftKey) e.preventDefault();
      triggerElement?.focus();
    };
    element.addEventListener('pointerenter', enter);
    element.addEventListener('pointerleave', leave);
    element.addEventListener('keydown', key);
    defer(() => { if (popupElement === element) popupElement = undefined; element.removeEventListener('pointerenter', enter); element.removeEventListener('pointerleave', leave); element.removeEventListener('keydown', key); });
  };
  defer(cancel);
  return { open, trigger, popup, show, hide };
}
