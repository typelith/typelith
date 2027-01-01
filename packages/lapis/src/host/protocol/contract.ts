import { BackChain } from '../window/back.js';
import { attrName } from '../../dom/attr-ids.js';
import { ELEMENT_KINDS, COMMAND_EVENT_NAMES } from '../../dom/command-ids.js';
import type { DOMRect, Element, Event } from '../../dom/dom-types.js';
export type ElementKind = 'view' | 'text' | 'image' | 'icon' | 'input' | 'textarea' | 'scroll' | 'link' | 'path'
  // <Svg> and its shapes
  | 'svg' | SvgShapeKind;
export type SvgShapeKind = 'svg:path' | 'svg:circle' | 'svg:ellipse' | 'svg:rect' | 'svg:line' | 'svg:polyline' | 'svg:polygon' | 'svg:g';
export type UiEventName = 'dblclick' | 'contextmenu' | 'focusin' | 'focusout' | 'click' | 'pointerdown' | 'pointermove' | 'pointerup' | 'pointerenter' | 'pointerleave' | 'pointercancel' | 'keydown' | 'keyup' | 'focus' | 'blur' | 'input' | 'change' | 'scroll' | 'wheel' | 'load' | 'error'
  // text editing
  | 'beforeinput' | 'compositionstart' | 'compositionupdate' | 'compositionend' | 'selectionchange' | 'copy' | 'cut' | 'paste'
  // A trackpad pinch (WebKit's GestureEvent; the native host sends the same three for the OS trackpad gesture)
  | 'gesturestart' | 'gesturechange' | 'gestureend';
/** Without the out-of-scope style methods. */
export abstract class Host<N> {
  abstract createElement(kind: ElementKind): N;
  abstract createText(s: string): N;
  abstract insert(parent: N, child: N, before: N | null): void;
  abstract remove(node: N): void;
  abstract setStyleValue(node: N, property: import('../../styling/style.js').StyleProperty, value: import('../../styling/style.js').StyleValue): void;
  abstract setText(node: N, s: string): void;
  abstract setAttribute(node: N, name: string, value: string | null): void;
  abstract listen(node: N, ev: UiEventName, handler: (event: Event) => void): void;
  abstract measure(node: N): DOMRect;
  abstract requestFrame(callback: (time: number) => void): void;
}
/** Private bridges for refs, portals and event-root cleanup. */
export abstract class MountHost<N> extends Host<N> {
  /** Reports platform routes, independently of hardware and user preferences. */
  get supportsHaptic(): boolean { return false; }
  get supportsMenuBar(): boolean { return false; }
  haptic?(kind: import('../native/native-menu.js').HapticKind): void;
  setMenuBar?(items: readonly import('../native/native-menu.js').NativeMenuItem[], onSelect: (id: string) => void): () => void;
  popupMenu?(items: readonly import('../native/native-menu.js').NativeMenuItem[], at: import('../native/native-menu.js').MenuAnchor): Promise<string | null> | undefined;
  readonly back = new BackChain(() => {
    const n = this.focused();
    return n === null ? null : this.element(n);
  }, () => this.cancelComposition(), (enabled, horizontal) => this.publishBack(enabled, horizontal));
  protected cancelComposition(): void {}
  protected publishBack(_enabled: boolean, _horizontal: boolean): void {}
  relocate(parent: N, child: N, before: N | null): void { this.insert(parent, child, before); }
  abstract consumePointer(id: number): void;
  /** An element answers a long press of the contact going down: the host must not start one of its own (text selection). */
  claimLongPress(): void {}
  /** Runs `fn` once the input that has arrived by now is dispatched; at once where timers and input come in their order. */
  afterInput(fn: () => void): void { fn(); }
  /** The compiler's integer ids (ELEMENT_KINDS / attr-ids / COMMAND_EVENT_NAMES indexes) straight from commands.ts. A host
   *  that keys its tables by name keeps the 1-line forwarding; a host keyed by number overrides them. */
  createElementId(kind: number): N { return this.createElement(ELEMENT_KINDS[kind] as ElementKind); }
  setAttrId(node: N, id: number, value: string | null): void { this.setAttribute(node, attrName(id), value); }
  listenId(node: N, event: number, handler: (event: Event) => void): void { this.listen(node, COMMAND_EVENT_NAMES[event] as UiEventName, handler); }
  /** Structural boundary with no layout or paint contribution. */
  createMarker?(): N;
  /** Remove complete native subtrees before releasing per-node metadata. */
  removeBatch?(nodes: readonly N[]): void;
  /** The render root using this host (window, options, renderer); hosts run event handlers through `context.event`. */
  context?: import('../../window/window.js').RenderRoot;
  /** Window of this render: shared per real window on the Web, one per render elsewhere. Released by `dispose`. */
  abstract createWindow(options: import('../../window/window.js').RenderOptions): import('../../window/window.js').WindowState;
  /** 'instant': motion jumps to its targets and exit animations finish synchronously (test hosts); otherwise frames are animated. */
  motion?: 'instant' | 'clock';
  themeContainer?(parent: N, before: N | null): N;
  setTheme?(node: N, value: import('../../window/window.js').ThemeData, scheme: 'light' | 'dark'): void;
  /** The app-wide color scheme setting changed (Theme.setColorScheme, or the system scheme while following it); `resolved` is what renders. */
  setColorScheme?(setting: 'light' | 'dark' | 'system', resolved: 'light' | 'dark'): void;
  /** The language the app is shown in (BCP 47); empty follows the system, or the page, again. */
  setLanguage?(tag: string): void;
  /** Bind a compositor channel (Prop number, or 64 + color slot) of `node` to a compositor value (vid 0 unbinds). Hosts without
   *  a compositor return false: bindings then follow the value with setStyleValue. */
  bindValue(_node: N, _prop: number, _vid: number): boolean { return false; }
  /** Bind a scroll container's ScrollX (7) / ScrollY (8) to a compositor value, two-way (vid 0 unbinds); quiet: no
   *  Scroll events (nobody listens). Hosts without a compositor return false: the binding then syncs through scroll events. */
  bindScroll(_node: N, _prop: number, _vid: number, _quiet: boolean): boolean { return false; }
  /** Bind a compositor gesture on `node` (kind 1 drag / 2 pinch; vx = vy = 0 removes that kind; see drag.ts GestureOps).
   *  Hosts without a compositor return false: the gesture then runs in script on pointer events. */
  bindGesture(_node: N, _kind: number, _flags: number, _vx: number, _vy: number, _params: number[], _snaps: number[]): boolean { return false; }
  /** GestureAction (2 disarm, 3 arm) for the compositor gestures of `node`. */
  gestureCtl(_node: N, _action: number): void {}
  /** The node's maximum scroll on an axis (0 = x, 1 = y) for script scroll bindings; Infinity when unknown. */
  scrollMax(_node: N, _axis: number): number { return Infinity; }
  /** (Web): drive `property` of `node` from `container`'s scroll on `axis` through the piecewise-linear map input → output
   *  (clamped) as a CSS scroll-driven animation. Returns the function that removes it, or null when the host cannot (then the
   *  binding follows the value in script). */
  scrollTimeline(_node: N, _property: string, _container: N, _axis: number, _input: readonly number[], _output: readonly number[]): (() => void) | null { return null; }
  /** A literal class whose style id the module resolved once in its prologue (release: `const $S_… = classStyle("…")`).
   *  Hosts without style ids set the class text. */
  setClassStyle(node: N, literal: string, _style: number): void { this.setAttribute(node, 'class', literal); }
  abstract setFilters(node: N, rules: readonly import('../../text-input/filters.js').InputFilter[]): void;
  imageSource(node: N, src: import('../../graphics/assets.js').ImageSource | undefined): void {
    this.setAttribute(node, 'src', typeof src === 'string' ? src : null);
  }
  /** Let pointer hits pass through this node's own box to whatever is below (children still hit). */
  abstract setHitThrough(node: N, through: boolean): void;
  /** Detach a recycling slot without destroying its bindings. */
  abstract detach(node: N): void;
  abstract connected(node: N): boolean;
  abstract hasFocus(node: N): boolean;
  /** Whether a page that is shown again may give `node` the focus it had. Not to a text field after a touch or a click: that brings up
   *  the on-screen keyboard. */
  refocuses(_node: N): boolean { return true; }
  abstract watchFocus(callback: () => void): () => void;
  abstract now(): number;
  abstract timer(fn: () => void, ms: number): number;
  abstract cancelTimer(id: number): void;
  abstract startExit(node: N, mode: 'sync' | 'wait' | 'popLayout'): void | Promise<void>;
  cancelExit(_node: N): void {}
  abstract children(node: N): N[];
  abstract next(node: N): N | null;
  abstract element(node: N): Element;
  abstract target(element: Element): N;
  /** Window layer roots: two full-window containers under the window root, hierarchy below topLayer (created on first use). */
  abstract layers(): { root: N; hierarchy: N; top: N };
  abstract hasLayers(): boolean;
  /** A full-window, hit-through container for one layered Portal. */
  abstract createLayer(modal?: boolean): N;
  /** Modal blocking: the subtree cannot be hit, focused or read by screen readers. */
  abstract setInert(node: N, inert: boolean): void;
  /** Modal blocking of the app content: everything under the window root but the layer roots, also what is inserted while it lasts. */
  abstract setContentInert(inert: boolean): void;
  /** A rebuilt native tree receives its first layout before editor restoration. */
  afterLayout(_fn: () => void): void {}
  draft(_node: N, editor: import('../../dom/dom-types.js').InputElement): string { return editor.value; }
  /** The focused node (null when nothing is focused). */
  abstract focused(): N | null;
  /** The focused element shows keyboard focus (`:focus-visible`). */
  abstract focusShown(): boolean;
  /** The Tab order inside `node` (itself included): focusable, not disabled, not blocked, tabIndex >= 0. */
  abstract tabOrder(node: N): N[];
  /** Anchored positioning: keep `node` placed against `target` (native: Rust anchor.rs; Web: CSS anchor positioning or a TS
   *  fallback; testing: recorded). The node becomes absolutely positioned. With `rect` it is placed against that rectangle (window
   *  coordinates, read again on each update), which moves with `target` (null: the window). `onSide` runs when the node is on
   *  another side than before, starting from the requested one. Returns the function that stops it. */
  abstract anchor(node: N, target: N | null, placement: AnchorPlacement, onSide: (side: AnchorPlacement['side']) => void, rect?: () => Box): () => void;
  /** Keep `node`, inside the anchored `overlay`, on the edge of `overlay` that faces its target (see placeArrow). */
  abstract anchorArrow(node: N, overlay: N): () => void;
  /** A value only the accessibility semantics read; hosts
   *  without semantics (the Web host, whose DOM keeps author attributes only) leave it out. `null` clears it. */
  setSemanticHint?(node: N, name: string, value: string | null): void;
  /** The content of a scroll container moved by this much under its viewport: added to where it stands when that is drawn, under a
   *  finger, a deceleration or an animation, which go on. A host without it takes the new position as `scrollTo` does. */
  shiftScroll?(node: N, dx: number, dy: number): void;
  abstract dispose(): void;
}
/** Placement of an anchored node: side of the target, alignment along it, gap to it, minimum distance to the window edges, and
 *  whether it may flip to the opposite side / shift along the side to stay in the window. `fit` limits its height (left and right:
 *  its width) to the room on its side, or on the longer side when it is too long for both. The limit follows the window, the keyboard
 *  and the target, but waits for the end of a scroll: scrolling moves the node without a layout. */
export interface AnchorPlacement {
  readonly side: 'top' | 'right' | 'bottom' | 'left';
  readonly align: 'start' | 'center' | 'end';
  readonly offset: number;
  readonly padding: number;
  readonly flip: boolean;
  readonly shift: boolean;
  readonly fit?: boolean | undefined;
}
/** Placement string ("bottom-start", "top", "right-end" …): side, then optional alignment (default center); default "bottom-start". */
export function parsePlacement(text: string | undefined): { side: AnchorPlacement['side']; align: AnchorPlacement['align'] } {
  const value = text ?? 'bottom-start', dash = value.indexOf('-');
  const side = dash < 0 ? value : value.slice(0, dash), align = dash < 0 ? 'center' : value.slice(dash + 1);
  if (side !== 'top' && side !== 'right' && side !== 'bottom' && side !== 'left') throw new Error('Invalid placement ' + value);
  if (align !== 'start' && align !== 'center' && align !== 'end') throw new Error('Invalid placement ' + value);
  return { side, align };
}
/** A rectangle in window coordinates. */
export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/** The length left on `side` of `a` in a W×H window, inside the padding. */
function room(side: AnchorPlacement['side'], a: Box, W: number, H: number, p: AnchorPlacement): number {
  return side === 'bottom' ? H - p.padding - (a.y + a.height + p.offset) : side === 'top' ? a.y - p.offset - p.padding
    : side === 'right' ? W - p.padding - (a.x + a.width + p.offset) : a.x - p.offset - p.padding;
}
const opposite = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' } as const;
/** The TS placement algorithm (Web fallback), the twin of Rust anchor.rs `compute`: the position of a w×h box against `a` in a W×H
 *  window. Both run crates/lapis/tests/placement-cases.json. It flips only when its own side is too short and the other one is not (`fit`: or
 *  is the longer of two that are too short). */
export function placeBox(a: Box, w: number, h: number, W: number, H: number, p: AnchorPlacement): { x: number; y: number; side: AnchorPlacement['side'] } {
  const vertical = p.side === 'top' || p.side === 'bottom', size = vertical ? h : w;
  const own = room(p.side, a, W, H, p), other = room(opposite[p.side], a, W, H, p);
  const side = p.flip && size > own && (size <= other || p.fit === true && other > own) ? opposite[p.side] : p.side;
  const main = side === 'bottom' ? a.y + a.height + p.offset : side === 'top' ? a.y - p.offset - h : side === 'right' ? a.x + a.width + p.offset : a.x - p.offset - w;
  const lo = vertical ? a.x : a.y, slack = vertical ? a.width - w : a.height - h;
  let cross = p.align === 'start' ? lo : p.align === 'end' ? lo + slack : lo + slack / 2;
  if (p.shift) cross = Math.max(p.padding, Math.min(cross, vertical ? W - p.padding - w : H - p.padding - h));
  return vertical ? { x: cross, y: main, side } : { x: main, y: cross, side };
}
/** The twin of Rust anchor.rs `limit`: the longest a `fit` box may be along its side. Cut to it, `placeBox` picks the right side. */
export function fitLength(a: Box, W: number, H: number, p: AnchorPlacement): number {
  const own = room(p.side, a, W, H, p);
  return Math.max(0, p.flip ? Math.max(own, room(opposite[p.side], a, W, H, p)) : own);
}
/** The twin of Rust anchor.rs `arrow`: the origin of an arrow box of `size`, centred on the edge of `floating` that faces the
 *  target, at the target's centre, and clear of the rounded corners (`radii`: top-left, top-right, bottom-right, bottom-left).
 *  `extent` is the size it covers once rotated. Without enough straight edge it sits in the middle. */
export function placeArrow(floating: Box, target: Box, side: AnchorPlacement['side'], radii: readonly [number, number, number, number], size: readonly [number, number], extent: readonly [number, number]): { x: number; y: number } {
  const vertical = side === 'top' || side === 'bottom';
  const start = radii[side === 'top' ? 3 : side === 'left' ? 1 : 0], end = radii[side === 'bottom' ? 1 : side === 'right' ? 3 : 2];
  const lo = vertical ? floating.x : floating.y, length = vertical ? floating.width : floating.height, half = extent[vertical ? 0 : 1] / 2;
  const low = lo + start + half, high = lo + length - end - half;
  const cross = low > high ? lo + length / 2 : Math.min(high, Math.max(low, vertical ? target.x + target.width / 2 : target.y + target.height / 2));
  const main = side === 'bottom' ? floating.y : side === 'top' ? floating.y + floating.height : side === 'right' ? floating.x : floating.x + floating.width;
  return { x: (vertical ? cross : main) - size[0] / 2, y: (vertical ? main : cross) - size[1] / 2 };
}

/** Node x/y locate the upper left of the shape. All dimensions are logical pixels. */
export interface DiagramNode {
  id: string; label: string; shape: string;
  x: number; y: number; width: number; height: number;
}
export interface DiagramEdge {
  from: string; to: string; label: string;
  /** Mermaid operator. Undirected edges have empty arrowhead points. */
  style: string;
  d: string; points: string; lx: number; ly: number;
}
export interface FlowchartLayout {
  direction: string; width: number; height: number; error: string;
  nodes: DiagramNode[]; edges: DiagramEdge[];
}
/** Glyph y is the alphabetic baseline. */
export interface MathGlyph {
  text: string; x: number; y: number; size: number; italic: boolean;
}
export interface MathPath { d: string; strokeWidth: number }
export interface MathLayout {
  width: number; height: number; error: string; glyphs: MathGlyph[]; paths: MathPath[];
}
