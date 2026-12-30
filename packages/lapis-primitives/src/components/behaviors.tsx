import { View, portal, exit, Window, type AnchorPlacement, type Attachment, type Child, type Element, type Event, type KeyboardEvent } from '@lapisui/core';
import { bindBack, describe, sessionService, consumePointer, anchorElement, elementChildren, tabOrder, hitThrough, parsePlacement, type VirtualElement } from '@lapisui/core/bridge';
export type { VirtualElement } from '@lapisui/core/bridge';
/**
 * Behaviour attachments of the headless components: dismiss, focusTrap, anchor, tooltip, rovingFocus, typeahead.
 * Each is an ordinary `use` attachment, so it can be added to any element of the user's own; the components use the same ones.
 * Escape and outside presses are handled here, not in Portal: one listener pair per window root, one stack of layers.
 */
import { defer, effect, signal, untracked } from '@lapisui/core/signals';
import { currentHost, setAttribute, uid } from './shared.js';

// ───────── dismiss ─────────

export type DismissReason = 'escape' | 'outside';
export interface DismissOptions {
  /** Elements that count as inside besides the attached one (the trigger, the anchor). */
  inside?: () => readonly (Element | null | undefined)[];
  /** Escape dismisses (default true). */
  escape?: boolean;
  /** A press outside dismisses (default true). */
  outside?: boolean;
  /** The layer is modal: the blocked content below it receives no presses, and a press that reaches only the window root (the Web's
   *  inert content) is not outside. Presses on elements of the layer outside the attached one (an overlay) still are. */
  modal?: boolean;
}
class DismissEntry {
  constructor(readonly element: Element, readonly onDismiss: (reason: DismissReason, event: Event) => void, readonly options: DismissOptions) {}
  contains(target: Element | null): boolean {
    if (target === null) return false;
    if (this.element.contains(target)) return true;
    for (const other of this.options.inside?.() ?? []) if (other && other.contains(target)) return true;
    return false;
  }
}
/** Presses on these never dismiss (the Toaster's viewport: toasts sit above everything and must not close a menu). */
function dismissStack(): DismissStack {
  return sessionService('@lapisui/primitives/dismiss', () => new DismissStack(Window.root));
}
export function dismissBranch(element: Element): void {
  const branches = dismissStack().branches;
  branches.add(element);
  defer(() => { branches.delete(element); });
}
class BackDismissEvent implements Event {
  readonly type = 'back';
  readonly bubbles = false;
  readonly cancelable = true;
  defaultPrevented = false;
  constructor(readonly target: Element, readonly timeStamp: number) {}
  get currentTarget(): Element { return this.target; }
  preventDefault(): void { this.defaultPrevented = true; }
  stopPropagation(): void {}
  stopImmediatePropagation(): void {}
}
class DismissStack {
  readonly branches = new Set<Element>();
  readonly entries: DismissEntry[] = [];
  constructor(readonly root: Element) {}
  private unbind: (() => void) | undefined;
  private top(): DismissEntry | undefined {
    const last = this.entries[this.entries.length - 1];
    return last?.options.escape === false ? undefined : last;
  }
  private syncBack(previous: DismissEntry | undefined): void {
    const top = this.top();
    if (top === previous) return;
    this.unbind?.();
    this.unbind = top && bindBack(top.element, 'overlay', e => {
      if (e.kind === 'BackCommit' || e.kind === 'BackInvoke')
        top.onDismiss('escape', new BackDismissEvent(top.element, currentHost().now()));
    });
  }
  add(entry: DismissEntry): void {
    const previous = this.top();
    if (!this.entries.length) {
      this.root.addEventListener('pointerdown', this.down);
      this.root.addEventListener('keydown', this.key);
    }
    const below = this.entries.findIndex(other => entry.element.contains(other.element));
    if (below < 0) this.entries.push(entry);
    else this.entries.splice(below, 0, entry);
    this.syncBack(previous);
  }
  readonly down = (event: Event): void => {
    const target = event.target;
    for (const branch of this.branches) if (target !== null && branch.contains(target)) return;
    for (const entry of this.entries.slice().reverse()) {
      if (entry.contains(target)) return;
      if (entry.options.modal && (target === null || target === this.root)) return;
      if (entry.options.outside !== false) entry.onDismiss('outside', event);
      // A press outside a modal layer (its overlay) never moves focus: closing gives it back to the opener.
      if (entry.options.modal) { consumePointer((event as import('@lapisui/core').PointerEvent).pointerId); event.preventDefault(); return; }
    }
  };
  readonly key = (event: Event): void => {
    const key = event as KeyboardEvent;
    if (key.isComposing || key.key !== 'Escape' || key.defaultPrevented) return;
    const top = this.top();
    if (!top) return;
    // The handler sees the event before it is consumed (preventDefault() there means "stay open").
    top.onDismiss('escape', event);
    key.preventDefault();
  };
  remove(entry: DismissEntry): void {
    const index = this.entries.indexOf(entry);
    if (index < 0) return;
    const previous = this.top();
    this.entries.splice(index, 1);
    this.syncBack(previous);
    if (this.entries.length === 0) {
      this.root.removeEventListener('pointerdown', this.down);
      this.root.removeEventListener('keydown', this.key);
    }
  }
}
/** Calls `onDismiss` on Escape (the topmost layer only) and on a pointer press outside the element (from the topmost layer down to the
 *  first that contains the press or is modal). Layers stack in attach order per window (an
 *  ancestor of an attached element goes below it). */
export function dismiss(onDismiss: (reason: DismissReason, event: Event) => void, options: DismissOptions = {}): Attachment<Element> {
  return element => {
    const stack = dismissStack(), entry = new DismissEntry(element, onDismiss, options);
    stack.add(entry);
    defer(() => stack.remove(entry));
    exit(() => stack.remove(entry), { onCancel: () => stack.add(entry) })(element);
  };
}

// ───────── focus ─────────

export interface FocusTrapOptions {
  /** Element to focus on attach (default: the first in Tab order, else the element itself). */
  initialFocus?: (() => Element | null | undefined) | undefined;
  /** Give focus back to the element focused before, when focus is inside (or nowhere) on detach (default true). */
  restoreFocus?: boolean | undefined;
  /** Tab and Shift+Tab wrap inside the element (default true). Without it only the initial and restored focus apply. */
  loop?: boolean | undefined;
}
/** Moves focus to `to` unless it already moved somewhere else; retried once after the current task (a modal layer that is closing
 *  may still block it). */
export function restoreFocus(host: ReturnType<typeof currentHost>, from: Element | undefined, to: Element): void {
  const focusedInside = (): boolean => { const node = host.focused(); return node === null || (from !== undefined && from.contains(node)); };
  if (!focusedInside()) return;
  to.focus();
  if (host.focused() === null) void Promise.resolve().then(() => { if (host.focused() === null) to.focus(); });
}
/** Focus moves into the element on attach, Tab cycles inside it, and focus returns on detach. */
export function focusTrap(options: FocusTrapOptions = {}): Attachment<Element> {
  return element => {
    const host = currentHost();
    const before = host.focused(), previous = before === null ? null : before;
    const order = (): Element[] => tabOrder(element);
    const first = options.initialFocus?.() ?? (order().length > 0 ? order()[0]! : element);
    first.focus();
    const key = (event: Event): void => {
      const e = event as KeyboardEvent;
      if (e.key !== 'Tab' || e.defaultPrevented || options.loop === false) return;
      const list = order(), current = host.focused(), index = current === null ? -1 : list.indexOf(current);
      if (list.length === 0) { e.preventDefault(); return; }
      if (e.shiftKey ? index <= 0 : index < 0 || index === list.length - 1) {
        e.preventDefault();
        (e.shiftKey ? list[list.length - 1] : list[0])!.focus();
      }
    };
    element.addEventListener('keydown', key);
    defer(() => {
      element.removeEventListener('keydown', key);
      if (options.restoreFocus !== false && previous !== null) restoreFocus(host, element, previous);
    });
  };
}

// ───────── anchor ─────────

export type Placement = 'top' | 'right' | 'bottom' | 'left' | `${'top' | 'right' | 'bottom' | 'left'}-${'start' | 'center' | 'end'}`;
export interface AnchorOptions {
  /** Side of the anchor and alignment along it (default "bottom-start"). */
  placement?: Placement | undefined;
  /** Gap to the anchor in px (default 4). */
  offset?: number | undefined;
  /** Minimum distance to the window edges in px (default 8). */
  padding?: number | undefined;
  /** Flip to the opposite side when it does not fit (default true). */
  flip?: boolean | undefined;
  /** Shift along the side to stay inside the window (default true). */
  shift?: boolean | undefined;
  /** Limit the height (left and right: the width) to the room on its side, or on the longer side when it is too long for both
   *  (default false). Popover, Menu and Select contents scroll inside themselves; an element of your own scrolls as you style it. */
  fit?: boolean | undefined;
}
export function anchorPlacement(options: AnchorOptions, defaultPlacement?: Placement): AnchorPlacement {
  const placement = { ...parsePlacement(options.placement ?? defaultPlacement), offset: options.offset ?? 4, padding: options.padding ?? 8, flip: options.flip !== false, shift: options.shift !== false };
  return options.fit ? { ...placement, fit: true } : placement;
}
export function anchorSide(options: AnchorOptions, defaultPlacement?: Placement): AnchorSide {
  return parsePlacement(options.placement ?? defaultPlacement).side;
}
export function anchorAlign(options: AnchorOptions, defaultPlacement?: Placement): AnchorPlacement['align'] {
  return parsePlacement(options.placement ?? defaultPlacement).align;
}
export type AnchorSide = AnchorPlacement['side'];
export type AnchorTarget = Element | VirtualElement;
/** Positions the element against the target (§6.3: native Rust anchor.rs, following scrolls in the compositor; Web CSS anchor
 *  positioning with a TS fallback). `target` is an element or a rectangle (VirtualElement: a selection, a pointer position), or a
 *  function read in an effect, e.g. a ref signal. `onSideChange` runs when the element is on another side of the target than
 *  before, starting from the requested one; a flip on opening is known before the first frame. */
export function anchor(
  target: AnchorTarget | (() => AnchorTarget | null | undefined),
  options: AnchorOptions & { onSideChange?: ((side: AnchorSide) => void) | undefined } = {},
  onSideChange?: ((side: AnchorSide) => void) | undefined,
  defaultPlacement?: Placement,
): Attachment<Element> {
  return element => {
    let side: AnchorSide | undefined;
    const report = (next: AnchorSide): void => { if (next !== side) { side = next; (onSideChange ?? options.onSideChange)?.(next); } };
    effect(() => {
      const placement = anchorPlacement(options, defaultPlacement);
      if (side === undefined) side = placement.side;
      const to = typeof target === 'function' ? target() : target;
      if (!to) return;
      const stop = untracked(() => { report(placement.side); return anchorElement(element, to, placement, report); });
      defer(stop);
    });
  };
}

// ───────── tooltip ─────────

export interface TooltipOptions extends Omit<AnchorOptions, 'fit'> {
  /** Delay before showing on pointer hover in ms (default 700). Keyboard focus shows at once. */
  delay?: number | undefined;
  /** Extra props of the tooltip element (class, style, id). */
  class?: import('@lapisui/core').ClassValue;
  style?: import('@lapisui/core').CSSProperties | undefined;
}
/** A tooltip for the element: shown on hover (after `delay`) or keyboard focus, hidden on leave, blur, press or Escape. Rendered in an
 *  automatic Portal layer, anchored to the element (default placement "top"), role="tooltip", not hit-testable; the element gets
 *  aria-describedby while it shows. */
export function tooltip(content: Child | (() => Child), options: TooltipOptions = {}): Attachment<Element> {
  return trigger => {
    const host = currentHost(), open = signal(false), id = uid('tooltip');
    let timer: number | undefined;
    const cancel = (): void => { if (timer !== undefined) { host.cancelTimer(timer); timer = undefined; } };
    const show = (): void => { cancel(); const delay = options.delay ?? 700; if (delay <= 0) open.value = true; else timer = host.timer(() => { timer = undefined; open.value = true; }, delay); };
    const showNow = (): void => { cancel(); open.value = true; };
    const hide = (): void => { cancel(); open.value = false; };
    // the Escape that closes the tooltip is used up: a dialog around the trigger stays
    const key = (event: Event): void => { if ((event as KeyboardEvent).key === 'Escape' && open.peek()) { hide(); event.preventDefault(); } };
    // focus that a press brings is not keyboard focus
    let pressed = false;
    const down = (): void => { pressed = true; hide(); }, up = (): void => { pressed = false; };
    const focus = (): void => { if (!pressed) showNow(); }, leave = (): void => { up(); hide(); };
    const listeners: [string, (event: Event) => void][] = [['pointerenter', show], ['pointerleave', leave], ['focus', focus], ['blur', leave], ['pointerdown', down], ['pointerup', up], ['pointercancel', up], ['keydown', key]];
    for (const [type, fn] of listeners) trigger.addEventListener(type, fn);
    defer(() => { cancel(); for (const [type, fn] of listeners) trigger.removeEventListener(type, fn); });
    const placement: AnchorOptions = { ...options, placement: options.placement ?? 'top' };
    effect(() => {
      if (!open.value) return;
      describe(trigger, id);
      const handle = untracked(() => portal(() => {
        const use = [(element: Element): void => {
          const side = (value: AnchorSide): void => setAttribute(element, 'data-side', value);
          hitThrough(element); setAttribute(element, 'data-state', 'open'); side(anchorPlacement(placement).side);
          anchor(trigger, { ...placement, onSideChange: side })(element);
        }];
        const body = typeof content === 'function' ? (content as () => Child)() : content;
        return <View id={id} role="tooltip" class={options.class} style={options.style} use={use}>{body}</View>;
      }));
      defer(() => void handle[Symbol.asyncDispose]());
    });
  };
}

// ───────── rovingFocus ─────────

export interface RovingFocusOptions {
  /** Arrow keys that move: vertical (Up/Down), horizontal (Left/Right) or both (default "both"). */
  orientation?: 'vertical' | 'horizontal' | 'both' | (() => 'vertical' | 'horizontal' | 'both' | undefined) | undefined;
  /** Wrap from the last item to the first and back (default true). */
  loop?: boolean | undefined;
  /** Items to pass over (disabled ones). */
  skip?: ((item: Element) => boolean) | undefined;
  /** Called with the item that received focus through the keys (Tabs activate on focus, RadioGroup checks). */
  onMove?: ((item: Element) => void) | undefined;
}
/** The container attachment, plus `item` for each item. Arrow keys move focus among the items in tree order; Home / End go to the ends. */
export interface RovingFocus extends Attachment<Element> {
  readonly item: Attachment<Element>;
  /** The registered items in tree order (needs the container to be attached). */
  items(): Element[];
  /** Where Tab enters the group: the first item that is `current`, else the first one; skipped items never. Tracked. */
  entry(current: (item: Element) => boolean): Element | undefined;
}
/** Items of `set` under `root`, in tree order. */
export function inTreeOrder(root: Element, set: ReadonlySet<Element>): Element[] {
  const out: Element[] = [];
  const visit = (element: Element): void => { if (set.has(element)) out.push(element); for (const child of elementChildren(element)) visit(child); };
  visit(root);
  return out;
}
export function rovingFocus(options: RovingFocusOptions = {}): RovingFocus {
  const registered = new Set<Element>(), changes = signal(0);
  const changed = (): void => { changes.value = changes.peek() + 1; };
  let container: Element | undefined;
  const items = (): Element[] => container === undefined ? [] : inTreeOrder(container, registered).filter(item => !options.skip?.(item));
  const attach = ((element: Element): void => {
    container = element; changed();
    const host = currentHost();
    const key = (event: Event): void => {
      const e = event as KeyboardEvent;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      // a field or a control inside a panel keeps its own arrow keys
      if (e.target !== element && !registered.has(e.target!)) return;
      const orientation = (typeof options.orientation === 'function' ? options.orientation() : options.orientation) ?? 'both';
      const vertical = orientation !== 'horizontal', horizontal = orientation !== 'vertical';
      const step = (vertical && e.key === 'ArrowDown') || (horizontal && e.key === 'ArrowRight') ? 1 : (vertical && e.key === 'ArrowUp') || (horizontal && e.key === 'ArrowLeft') ? -1 : 0;
      if (step === 0 && e.key !== 'Home' && e.key !== 'End') return;
      const list = items();
      if (list.length === 0) return;
      const current = host.focused(), index = current === null ? -1 : list.indexOf(current);
      let next: number;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = list.length - 1;
      else if (index < 0) next = step > 0 ? 0 : list.length - 1;
      else if (options.loop === false) next = Math.max(0, Math.min(list.length - 1, index + step));
      else next = (index + step + list.length) % list.length;
      e.preventDefault();
      const item = list[next]!;
      item.focus();
      options.onMove?.(item);
    };
    element.addEventListener('keydown', key);
    defer(() => { element.removeEventListener('keydown', key); if (container === element) { container = undefined; changed(); } });
  }) as { -readonly [K in keyof RovingFocus]: RovingFocus[K] } & Attachment<Element>;
  attach.item = element => { registered.add(element); changed(); defer(() => { registered.delete(element); changed(); }); };
  attach.items = items;
  attach.entry = current => { void changes.value; const list = items(); return list.find(current) ?? list[0]; };
  return attach;
}

// ───────── typeahead ─────────

export interface TypeaheadOptions {
  /** The buffer of typed characters resets after this many ms without a key (default 500). */
  timeout?: number;
  /** What a match does (default: focus it). */
  onMatch?: (item: Element) => void;
}
/** Printable keys typed on the element build a search string; the next item (after the focused one) whose label starts with it is
 *  matched. Typing the same character repeatedly cycles through items starting with it. */
export function typeahead(items: () => readonly (readonly [Element, string])[], options: TypeaheadOptions = {}): Attachment<Element> {
  return typeaheadSearch(items, options).attach;
}
/** typeahead() and whether a search is being typed: then a space belongs to it, not to the focused item. */
export function typeaheadSearch(items: () => readonly (readonly [Element, string])[], options: TypeaheadOptions = {}): { readonly attach: Attachment<Element>; readonly typing: () => boolean } {
  let buffer = '';
  const attach: Attachment<Element> = element => {
    const host = currentHost();
    let timer: number | undefined;
    const key = (event: Event): void => {
      const e = event as KeyboardEvent;
      if (e.isComposing || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || (e.key === ' ' && buffer === '')) return;
      if (timer !== undefined) host.cancelTimer(timer);
      timer = host.timer(() => { buffer = ''; timer = undefined; }, options.timeout ?? 500);
      buffer += e.key.toLowerCase();
      const list = items(), focused = host.focused(), current = focused === null ? -1 : list.findIndex(([item]) => item === focused);
      const repeated = buffer.length > 1 && [...buffer].every(c => c === buffer[0]), search = repeated ? buffer[0]! : buffer;
      const start = repeated || buffer.length === 1 ? current + 1 : Math.max(current, 0);
      for (let k = 0; k < list.length; k++) {
        const [item, label] = list[(start + k) % list.length]!;
        if (label.toLowerCase().startsWith(search)) { e.preventDefault(); (options.onMatch ?? (match => match.focus()))(item); return; }
      }
    };
    element.addEventListener('keydown', key);
    defer(() => { element.removeEventListener('keydown', key); if (timer !== undefined) host.cancelTimer(timer); buffer = ''; });
  };
  return { attach, typing: () => buffer !== '' };
}

/** In the current scope, before its layer opens: when the scope closes (after the layer, so a modal no longer blocks), focus returns to
 *  the element focused now if focus is inside `content()` or nowhere. Components call it before their Portal. */
export function returnFocus(content: () => Element | undefined, when: () => boolean = () => true): void {
  const host = currentHost(), before = host.focused(), previous = before === null ? null : before;
  defer(() => { if (previous !== null && when()) restoreFocus(host, content(), previous); });
}
