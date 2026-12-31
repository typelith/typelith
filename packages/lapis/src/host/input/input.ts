import { EditKind as K } from "../protocol/ui-commit.gen.js";
import { activates, activationKey } from '../../a11y/roles.js';
import { DismissedPointers } from '../../dom/events.js';
import type { WindowData } from "../../window/window.js";
import { slotOf } from "../protocol/segments.js";
import { batch, untracked } from '../../signals/index.js';
import { guard } from '../../runtime/callbacks.js';
import type { PointerType } from '../../dom/dom-types.js';
import type { UiEventName as Name } from '../protocol/contract.js';
import { NativeEvent, ListenerMaskBit, eventCode, eventType, newEvent, type EditEventInit, type GestureInit } from '../protocol/dispatch.js';
// Input state and subscriptions belong to the TS compositor session.
import { getNativeHost, getNativeSession } from "../native/native.js";
import * as D from "../native/session.js";
import { M_PX, PROP_LEFT, PROP_BOTTOM, PROP_POSITION } from "../../generated/style-fields.js";

// Text fields: the adapter registers each <Input> / <TextArea>; keys and pointer default actions reach its EditCore session.
/** Default action of Cmd / Ctrl+C when no input handles it (static text selection, selection.ts). */
export function registerCopy(hook: () => boolean): () => void { const subscribers = getNativeSession().copyHooks; subscribers.add(hook); return () => { subscribers.delete(hook); }; }
/** Modal Portals: a predicate for nodes that cannot be hit or focused (layers below the top modal). */
export function registerBlocker(test: (node: number) => boolean): () => void { const subscribers = getNativeSession().blockers; subscribers.add(test); return () => { subscribers.delete(test); }; }
export function isBlocked(n: number): boolean {
  if (getNativeSession().blockers.size === 0) return false;
  for (const test of getNativeSession().blockers) if (test(n)) return true;
  return false;
}
/** Window metrics observers: run() / setViewport / DeviceScale report through setWindowMetrics. */
export function watchWindowMetrics(callback: () => void): () => void { const subscribers = getNativeSession().metricObservers; subscribers.add(callback); return () => { subscribers.delete(callback); }; }
export function setWindowMetrics(width: number, height: number, scale: number): void {
  const st = inputState(); st.width = width; st.height = height; st.scale = scale;
  for (const callback of [...getNativeSession().metricObservers]) callback();
}
export interface TouchFieldCaret { readonly x: number; readonly y: number; readonly height: number }
export interface TouchFieldState {
  readonly key: string;
  readonly collapsed: boolean;
  readonly readOnly: boolean;
  readonly password: boolean;
  readonly all: boolean;
  readonly start: TouchFieldCaret;
  readonly end: TouchFieldCaret;
  readonly startNode: number;
  readonly endNode: number;
}
export interface TouchField {
  state(): TouchFieldState | undefined;
  beginWord(): void;
  beginHandle(part: "start" | "end"): void;
  dragTo(x: number, y: number, word: boolean): void;
  action(kind: "cut" | "copy" | "paste" | "all"): void;
}
/** Default actions of one input: keys go to the edit session; pointer positions the caret, drag selects, double-click selects a word, triple-click a paragraph. */
export interface TextField {
  /** Default action of keydown (not preventDefault-ed); returning true suppresses other default actions (Tab moving focus, etc.). */
  key(key: string, modifiers: number, code: string): boolean;
  /** A keydown the real platform's text input already handled: notifications only (copy / cut / paste). */
  platformKey?(key: string, modifiers: number): void;
  composing?(): boolean;
  /** Touch selection handles and floating editing bar (Android and non-iOS touch hosts). */
  touch?: TouchField;
  /** kind 0 press, 1 move (primary held), 2 release; x / y in window coordinates, detail = click count. Returns whether the field handled it. */
  pointer(kind: number, x: number, y: number, detail: number, modifiers: number): boolean;
  /** IME entry for tests and headless use (the virtual platform's setMarkedText / insertText / unmarkText / cancel). */
  ime(op: number, text: string, a: number, b: number, c: number, d: number): void;
}
/** Edit state of one host (NativeHost in adapter.ts): advances the virtual platform and takes delta batches each frame; draws caret, selection and composition underline after layout. */
export interface EditHost {
  frame(time: number): void;
  prepare(): void;
}
export function registerTextField(node: number, field: TextField): () => void {
  const fields = getNativeSession().textFieldsBySlot, slot = slotOf(node);
  fields[slot] = field; return () => { if (fields[slot] === field) fields[slot] = undefined; };
}
export function registerEditHost(host: EditHost): () => void {
  const subscribers = getNativeSession().editHosts; subscribers.add(host); return () => { subscribers.delete(host); };
}
export function registerInteractive(node: number): () => void {
  const roots = getNativeSession().interactiveNodes;
  roots.add(node);
  return () => { roots.delete(node); };
}
/** Nearest input at n or above it (0: none). */
export function textFieldOf(n: number): number {
  const session = getNativeSession();
  for (let c = n; c !== 0 && D.isValid(c); c = D.parentOf(c)) {
    if (session.textFieldsBySlot[slotOf(c)] !== undefined) return c;
    if (session.interactiveNodes.has(c)) return 0;
  }
  return 0;
}
export function textField(node: number): TextField | undefined { return getNativeSession().textFieldsBySlot[slotOf(node)]; }
/** Frame start: advances the virtual platform one frame and delivers due delta batches. */
export function editFrame(time: number): void { for (const h of [...getNativeSession().editHosts]) h.frame(time); }
export function prepareEdits(): void {
  const session = getNativeSession();
  if (!session.editHosts.size) return;
  session.segments.queueEdit(K.Appearance, 0);
  for (const host of [...session.editHosts]) host.prepare();
}
/** Gives pointer default actions to the input (when target is inside one). */
export function textPointer(kind: number, target: number, x: number, y: number, detail: number, modifiers: number): boolean {
  const field = textFieldOf(target);
  if (field === 0) return false;
  return getNativeSession().textFieldsBySlot[slotOf(field)]!.pointer(kind, x, y, detail, modifiers);
}
export function watchFocus(callback: () => void): () => void { const subscribers = getNativeSession().focusObservers; subscribers.add(callback); return () => { subscribers.delete(callback); }; }
export function watchCaptureCancellation(callback: (node: number) => void): () => void { const subscribers = getNativeSession().captureObservers; subscribers.add(callback); return () => { subscribers.delete(callback); }; }
/** A contact owns its capture even while a different contact is dispatching. Mouse id is 1. */
export class PointerTrack {
  target = 0;
  capture = 0;
  buttons = 0;
  hovered: number[] = [];
  pressed: number[] = [];
  pressure = 0;
  size = 1;
  prevented = false;
  constructor(readonly id: number, readonly type: PointerType = 'mouse', readonly press = 0, readonly primary = true) {}
}
export function pointerTrack(id: number): PointerTrack {
  const pointers = inputState().pointers;
  let p = pointers.get(id);
  if (!p) { p = new PointerTrack(id); pointers.set(id, p); }
  return p;
}

/** Input state (one per window; reset by run). */
export interface InputState {
  dismissed: DismissedPointers;
  /** Focused node (0 = none; a stale handle means the node was deleted and counts as none). */
  focus: number;
  /** Whether focus is focus-visible (moved by keyboard). */
  visible: boolean;
  /** Last input was a keyboard (decides focus-visible for programmatic focus(); starts true, as in Chrome: before any pointer use, focus() shows the focus ring). */
  keyboard: boolean;
  pointers: Map<number, PointerTrack>;
  /** The primary contact for editable surfaces which use the implicit capture API. */
  primaryId: number;
  mods: number;
  /** Held keys (for keydown repeat). */
  held: string[];
  /** Button that had focus when Space went down (clicked on keyup); 0 = none. */
  space: number;
  /** Frame clock (ms; the events' timeStamp). */
  time: number;
  /** Root node built by run (top-layer overlays hang under it; 0 = no run). */
  root: number;
  /** Top layer: last child of the root, absolute inset-0, itself excluded from hit testing; created on first use (0 = not yet). */
  layer: number;
  /** topLayer container: above the hierarchical layer (layer), covering the window (0 = not yet). */
  upper: number;
  /** Target of the last pointerdown that was not preventDefault-ed (0 = none): keyboard scrolling with no focus searches for a scroll container from it (as browsers do). */
  origin: number;
  /** Window size and device pixel ratio (0 = no run yet). */
  width: number;
  height: number;
  scale: number;
  environment?: WindowData;
}

/** Current input state (created on first use). */
export function inputState(): InputState {
  const v = getNativeSession().input;
  if (v !== undefined) return v as InputState;
  return resetInput();
}

/** Fresh input state (at run): no focus, no held keys. */
export function resetInput(): InputState {
  const s: InputState = { dismissed: new DismissedPointers(), focus: 0, visible: false, keyboard: true, pointers: new Map<number, PointerTrack>(), primaryId: 1, mods: 0, held: [], space: 0, time: 0, root: 0, layer: 0, upper: 0, origin: 0, width: 0, height: 0, scale: 1 };
  getNativeSession().input = s;
  return s;
}

// ───────── Overlays ─────────

/** a is in b's subtree (b included). */
export function isInside(a: number, b: number): boolean {
  for (let n = a; n !== 0 && D.isValid(n); n = D.parentOf(n)) if (n === b) return true;
  return false;
}

/** Creates an absolute inset-0 View under the root (positioned boxes paint after static siblings, so it is above the UI); excluded from hit testing itself. */
function createLayer(root: number): number {
  const l = D.createElement(D.VIEW);
  D.setStyleValue(l, PROP_POSITION, M_PX, 2);
  for (let p = PROP_LEFT; p <= PROP_BOTTOM; p++) D.setStyleValue(l, p, M_PX, 0);
  getNativeHost().setHitMode(l, 1);
  D.insert(root, l, 0);
  return l;
}

/** Container for hierarchical overlays, created on first use. */
export function topLayer(): number {
  const st = inputState();
  if (st.layer !== 0 && D.isValid(st.layer)) return st.layer;
  if (st.root === 0 || !D.isValid(st.root)) throw new Error("lapis: overlays (Portal / Popover / Dialog) need run()");
  return st.layer = createLayer(st.root);
}

/** topLayer: the second container above the hierarchical layer. */
export function upperLayer(): number {
  const st = inputState();
  topLayer();
  if (st.upper !== 0 && D.isValid(st.upper)) return st.upper;
  return st.upper = createLayer(st.root);
}

/** Portal inertness is the single source of hit and focus eligibility. */
export function filterHit(n: number): number {
  return n !== 0 && isBlocked(n) ? 0 : n;
}

/** Keyboard and accessibility actions share the focused element’s window coordinates. */
export function anchorContextMenu(event: NativeEvent, node: number): void {
  event.button = -1;
  event.clientX = originOf(node, 0) + D.nodeW(node) / 2;
  event.clientY = originOf(node, 1) + D.nodeH(node) / 2;
}

/** Window position of a node's border-box top-left (k = 0 x, 1 y): sum of layout positions minus presented scroll of ancestor scroll containers (as hit testing does). */
export function originOf(n: number, k: number): number {
  let s = 0;
  let p = n;
  while (p !== 0 && D.isValid(p)) {
    s += k === 0 ? D.nodeX(p) : D.nodeY(p);
    const q = D.parentOf(p);
    if (q !== 0 && D.isValid(q) && getNativeHost().scrollTarget(q) === q) s -= getNativeHost().scrollPos(q, k);
    p = q;
  }
  return s;
}

/** `aria-disabled="true"` on n itself: focusable and in the Tab order, but not activated. */
export function ariaDisabled(n: number): boolean {
  return D.getAttribute(n, "aria-disabled") === "true";
}

export function hasHandler(node: number, ev: number): boolean {
  return !!getNativeSession().listenersBySlot[slotOf(node)]?.get(eventType(ev))?.length;
}

/** A direct test injection targets one node. Input and compositor events use the same dispatcher. */
export function dispatch(node: number, ev: number): void {
  D.traceNode("dispatch", [node, ev]);
  dispatchEvent(ev, newEvent(ev, node, inputState().time, 0), false, true);
}

/** A beforeinput notification received after a platform edit is already committed cannot veto it. */
export function emit(node: number, kind: Name, init: EditEventInit | GestureInit | null = null, cancelable = true): boolean {
  const e = new NativeEvent(kind, node, inputState().time, 0, init);
  if (!cancelable) e.cancelable = false;
  return dispatchEvent(eventCode(kind), e, init !== null && 'scale' in init);
}

/** Freeze the path before listeners mutate the tree. Snapshot each node's listeners on arrival. */
export function dispatchEvent(ev: number, e: NativeEvent, local: boolean, direct = false): boolean {
  const session = getNativeSession();
  if (inputState().dismissed.consumes(e.type, e.pointerId)) return false;
  const path: number[] = [];
  for (let n = e.node; n !== 0 && D.isValid(n); n = D.parentOf(n)) {
    if (D.kindOf(n) !== 4) path.push(n);
    if (direct || !e.bubbles) break;
  }
  try {
    for (const n of path) {
      if (session.disposed) break;
      if (!D.isValid(n)) continue;
      if ((ev === ListenerMaskBit.Click || ev === ListenerMaskBit.DblClick) && ((D.nodeState(n) & 16) !== 0 || ariaDisabled(n))) break;
      const slot = slotOf(n);
      const list = session.listenersBySlot[slot]?.get(e.type)?.slice();
      const hover = ev === ListenerMaskBit.PointerEnter || ev === ListenerMaskBit.PointerLeave;
      if (!direct && ev >= 0 && (hover || list)) D.traceNode("dispatch", [n, ev]);
      if (hover) {
        let active = ev === ListenerMaskBit.PointerEnter;
        if (!active) for (const p of inputState().pointers.values()) if (p.id !== e.pointerId && p.hovered.includes(n)) { active = true; break; }
        getNativeHost().setHover(n, active);
      }
      if (!list) continue;
      const element = session.elementsBySlot[slot]!;
      if (e.target === null) e.target = element.host.element(e.node);
      e.currentTarget = element;
      if (local) {
        e.offsetX = e.clientX - originOf(n, 0);
        e.offsetY = e.clientY - originOf(n, 1);
      }
      for (const entry of list) {
        if (e.immediate || session.disposed || session.elementsBySlot[slot] !== element) break;
        if (!entry.removed) guard(() => element.host.invoke(n, () => batch(() => untracked(() => entry.handler(e)))), entry.owner);
      }
      if (e.stopped) break;
    }
  } finally { e.currentTarget = null; }
  return !e.defaultPrevented;
}

// ───────── Focus ─────────

// tabindex value (integer parsing as in HTML: leading whitespace, optional sign, digits; anything else = not written); -65536 = not focusable
function parseTabIndex(s: string): number {
  let i = 0;
  const n = s.length;
  while (i < n && (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9 || s.charCodeAt(i) === 10)) i++;
  let neg = false;
  if (i < n && (s.charCodeAt(i) === 45 || s.charCodeAt(i) === 43)) {
    neg = s.charCodeAt(i) === 45;
    i++;
  }
  let v = 0;
  let digits = 0;
  while (i < n && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57 && v < 65535) {
    v = v * 10 + (s.charCodeAt(i) - 48);
    i++;
    digits++;
  }
  if (digits === 0) return -65536;
  return neg ? (v > 65535 ? -65535 : -v) : v;
}

/** Node tabindex: the written value; buttons default to 0; other elements (and text nodes) are not focusable (-65536). */
export function tabIndexOf(n: number): number {
  const k = D.kindOf(n);
  if (k === 0 || k === 4 || k === D.MARKER) return -65536;
  const a = D.getAttribute(n, "tabindex");
  if (a !== null) {
    const v = parseTabIndex(a);
    if (v !== -65536) return v;
  }
  return hasActivationRole(n) ? 0 : -65536;
}

function hiddenFrom(n: number): boolean {
  for (let p = n; p !== 0 && D.isValid(p); p = D.parentOf(p)) if (D.kindOf(p) !== 4 && (D.styleField(p, 1) === 2 || getNativeHost().inlineClipped(p))) return true;
  return false;
}
/** `<Link>` (a Text with data-lapis="link"): Enter activates it (Space does not, like browser links); not when disabled / aria-disabled. */
function isLink(f: number): boolean {
  return f !== 0 && D.isValid(f) && D.kindOf(f) === 2 && D.getAttribute(f, "data-lapis") === "link" && (D.nodeState(f) & 16) === 0 && !ariaDisabled(f);
}

/** Focusable: has a tabindex (any value; -1 too: focus() and pointer focus it, it is only skipped in tab order) or is a button, is not disabled and not in a hidden subtree.
 *  An overflowing scroll container with no tabindex and no focusable content can also be focused by focus() and Tab (as Chrome's focusable scrollers; pointer does not focus it).
 *  aria-disabled does not affect focusability. */
export function isFocusable(n: number): boolean {
  if (!D.isValid(n)) return false;
  if (tabIndexOf(n) === -65536 && !focusableScroller(n)) return false;
  if ((D.nodeState(n) & 16) !== 0) return false;
  return !hiddenFrom(n) && !invisible(n) && !isBlocked(n);
}
/** visibility: hidden, its own or inherited (style field 128); a child that sets it back is seen. */
function invisible(n: number): boolean { return D.styleField(n, 128) === 1; }

// ───────── Scroll containers ─────────

/** n is a scroll container (element with overflow other than visible; same as scroll_target in hit testing). */
function isScroller(n: number): boolean {
  return D.kindOf(n) !== 4 && D.styleField(n, 30) === 1;
}
/** Maximum offset in this node's presented viewport, including keyboard avoidance and axis locks. */
export function scrollMax(n: number, k: number): number {
  return getNativeHost().scrollLimit(n, k);
}
/** Whether the subtree has a focusable element (tabindex or button / input, not disabled; hidden subtrees excluded). */
function hasFocusableInside(n: number): boolean {
  for (let c = D.firstChildOf(n); c !== 0; c = D.nextSiblingOf(c)) {
    if (D.kindOf(c) === 4 || D.styleField(c, 1) === 2 || getNativeHost().inlineClipped(c) || isBlocked(c)) continue;
    if (tabIndexOf(c) !== -65536 && (D.nodeState(c) & 16) === 0 && !invisible(c)) return true;
    if (hasFocusableInside(c)) return true;
  }
  return false;
}
/** A scroll container with no tabindex, overflowing (scrollable) and with nothing focusable inside: it enters tab order itself, else keyboard users cannot scroll it. */
function focusableScroller(n: number): boolean {
  if (D.getAttribute(n, "tabindex") !== null || !isScroller(n)) return false;
  if (scrollMax(n, 0) <= 0 && scrollMax(n, 1) <= 0) return false;
  return !hasFocusableInside(n);
}

/**
 * Default action of keydown: scrolls the nearest scroll container (outward from start) that can still scroll in this direction (none if all are at the end). Arrows 40 px, PageUp / PageDown and
 * Space (Shift+Space upward) 87.5% of the viewport (as Chrome), Home / End to the ends. Immediate (no smooth animation). Returns whether it scrolled.
 */
function keyboardScroll(start: number, key: string, mods: number): boolean {
  if ((mods & 14) !== 0) return false;
  let k = 1;
  let dir = 0;
  let step = 0;
  let page = false;
  if (key === "ArrowDown" || key === "ArrowUp") { dir = key === "ArrowDown" ? 1 : -1; step = 40; }
  else if (key === "ArrowRight" || key === "ArrowLeft") { k = 0; dir = key === "ArrowRight" ? 1 : -1; step = 40; }
  else if (key === "PageDown" || key === "PageUp") { dir = key === "PageDown" ? 1 : -1; page = true; }
  else if (key === " ") { dir = (mods & 1) !== 0 ? -1 : 1; page = true; }
  else if (key === "Home" || key === "End") { dir = key === "End" ? 1 : -1; step = -1; }
  else return false;
  if ((mods & 1) !== 0 && key !== " ") return false;
  for (let n = start; n !== 0 && D.isValid(n); n = D.parentOf(n)) {
    if (!isScroller(n)) continue;
    const max = scrollMax(n, k);
    if (max <= 0) continue;
    const at = getNativeHost().scrollValue(n, k);
    if (dir > 0 ? at >= max - 0.5 : at <= 0.5) continue;
    const size = k === 0 ? D.nodeW(n) : D.nodeH(n);
    const axes = k === 0 ? 1 : 2;
    if (step < 0) getNativeHost().scrollTo(n, dir > 0 ? max : 0, dir > 0 ? max : 0, axes, false, false);
    else {
      const d = dir * (page ? size * 0.875 : step);
      getNativeHost().scrollTo(n, d, d, axes, true, false);
    }
    return true;
  }
  return false;
}

/** Scrolls n into view in every ancestor scroll container (block / inline nearest: no move if visible; the default for focus() and Tab). */
export function scrollFocusIntoView(n: number): void {
  if (D.isValid(n)) getNativeHost().scrollIntoView(n, 3, 3, false);
}

/** Focused node (0 = none). */
export function activeElement(): number {
  const f = inputState().focus;
  return f !== 0 && D.isValid(f) ? f : 0;
}

function fireFocus(ev: number, target: number, related: number): void {
  const st = inputState();
  const e = newEvent(ev, target, st.time, 0);
  if (related && D.isValid(related)) e.relatedTarget = getNativeSession().elementsBySlot[slotOf(related)] ?? null;
  dispatchEvent(ev, e, false);
}

/**
 * Moves focus to n (0 = remove focus); `visible` is focus-visible. Order as in the DOM: old node loses focus / focus-visible state, then blur (no bubbling),
 * focusout (bubbles), new node enters the state, focus (no bubbling), focusin (bubbles); relatedTarget is the other side. If a handler of the old node moves focus,
 * that move wins (n is not focused). If focus is unchanged, only add focus-visible when it was missing.
 */
export function focusNode(n: number, visible: boolean): void {
  const session=getNativeSession(),previous=activeElement();session.focusDepth++;
  try { changeFocus(n,visible); }
  finally { if(session.focusDepth>0)session.focusDepth--;if(!session.disposed&&session.focusDepth===0&&previous!==activeElement())for(const callback of [...session.focusObservers])callback(); }
}
function changeFocus(n: number, visible: boolean): void {
  const session = getNativeSession();
  const st = inputState();
  const old = activeElement();
  if (n === old) {
    if (n !== 0 && visible && !st.visible) {
      st.visible = true;
      D.setNodeState(n, D.NodeState.FocusVisible, true);
    }
    return;
  }
  st.focus = 0;
  st.visible = false;
  if (old !== 0) {
    D.setNodeState(old, D.NodeState.Focus, false);
    D.setNodeState(old, D.NodeState.FocusVisible, false);
    fireFocus(ListenerMaskBit.Blur, old, n);
    if (session.disposed) return;
    if (D.isValid(old)) fireFocus(ListenerMaskBit.FocusOut, old, n);
    if (session.disposed) return;
    if (st.focus !== 0) return;
  }
  if (n === 0 || !D.isValid(n)) return;
  st.focus = n;
  st.visible = visible;
  D.setNodeState(n, D.NodeState.Focus, true);
  if (visible) D.setNodeState(n, D.NodeState.FocusVisible, true);
  fireFocus(ListenerMaskBit.Focus, n, old);
  if (session.disposed) return;
  if (D.isValid(n)) fireFocus(ListenerMaskBit.FocusIn, n, old);
}

/** Focuses n (nothing if not focusable, as in the DOM). Without focusVisible the last input decides: keyboard (or no input yet) is focus-visible, pointer is not.
 *  Then scrolls n into view (nearest) unless preventScroll (as DOM `focus({ preventScroll })`). Screen reader Focus,
 *  text edit sessions and element focus() all go through here: it is the only authority on focus. */
export function focus(n: number, focusVisible?: boolean, preventScroll?: boolean): void {
  if (!isFocusable(n)) return;
  focusNode(n, focusVisible === undefined ? inputState().keyboard : focusVisible);
  if (preventScroll !== true && activeElement() === n) scrollFocusIntoView(n);
}

/** Removes focus (given n, only if n is focused). */
export function blur(n?: number): void {
  const cur = activeElement();
  if (cur === 0 || (n !== undefined && n !== cur)) return;
  focusNode(0, false);
}

// Collects tab order in document (pre-order): skips hidden subtrees, disabled and tabindex < 0; positive tabindex first by value (ties in document order), then 0
function collectTab(n: number, pos: number[], zero: number[]): void {
  if (D.kindOf(n) === 4) return;
  if (isBlocked(n)) return;
  if (D.styleField(n, 1) === 2 || getNativeHost().inlineClipped(n)) return;
  const t = tabIndexOf(n) === -65536 && focusableScroller(n) ? 0 : tabIndexOf(n);
  if (t >= 0 && (D.nodeState(n) & 16) === 0 && !invisible(n)) {
    if (t === 0) zero.push(n);
    else {
      let k = pos.length;
      pos.push(n);
      while (k > 0 && tabIndexOf(pos[k - 1]!) > t) {
        pos[k] = pos[k - 1]!;
        k--;
      }
      pos[k] = n;
    }
  }
  for (let c = D.firstChildOf(n); c !== 0; c = D.nextSiblingOf(c)) collectTab(c, pos, zero);
}

/** Tab order under root. */
export function tabOrder(root: number): number[] {
  const pos: number[] = [];
  const zero: number[] = [];
  collectTab(root, pos, zero);
  for (const z of zero) pos.push(z);
  return pos;
}

/** Tab / Shift+Tab: moves focus to the next / previous in tab order (wrapping; starts at the first / last when focus is not in it), with focus-visible, and scrolls it into view.
 *  `insertTab:` of text editing uses it too. */
export function moveFocus(root: number, backward: boolean): void {
  const order = tabOrder(root);
  if (order.length === 0) return;
  const i = order.indexOf(activeElement());
  const n = order.length;
  const k = i < 0 ? (backward ? n - 1 : 0) : backward ? (i + n - 1) % n : (i + 1) % n;
  const next = order[k]!;
  focusNode(next, true);
  if (activeElement() === next) scrollFocusIntoView(next);
}

/** Default action of pointerdown: focuses the target or its nearest focusable ancestor (without focus-visible); removes focus when none is focusable. */
export function focusFromPointer(target: number): void {
  inputState().origin = target;
  for (let n = target; n !== 0 && D.isValid(n); n = D.parentOf(n)) {
    if (tabIndexOf(n) !== -65536 && isFocusable(n)) {
      focusNode(n, false);
      return;
    }
  }
  focusNode(0, false);
}

// ───────── Pointer capture ─────────

function cancelCapture(p: PointerTrack): void {
  const node = p.capture;
  p.capture = 0;
  const session = getNativeSession();
  if (!node || !D.isValid(node)) return;
  const e = newEvent(ListenerMaskBit.PointerCancel, node, inputState().time, 0);
  e.pointerId = p.id; e.pointerType = p.type; e.isPrimary = p.primary;
  dispatchEvent(ListenerMaskBit.PointerCancel, e, false);
  for (const callback of [...session.captureObservers]) callback(node);
}
export function cancelPointerCapture(node: number): void {
  for (const p of inputState().pointers.values()) if (p.capture === node) cancelCapture(p);
}
export function cancelCapturesInside(node: number): void {
  for (const p of inputState().pointers.values()) if (p.capture && isInside(p.capture, node)) cancelCapture(p);
}
export function setPointerCapture(n: number, id = inputState().primaryId): void {
  const p = inputState().pointers.get(id);
  if (!p || !p.buttons || !D.isValid(n)) return;
  if (p.capture && p.capture !== n) cancelCapture(p);
  p.capture = n;
}
export function releasePointerCapture(n: number, id = inputState().primaryId): void {
  const p = inputState().pointers.get(id);
  if (p && p.capture === n) p.capture = 0;
}
export function hasPointerCapture(n: number, id = inputState().primaryId): boolean {
  return n !== 0 && inputState().pointers.get(id)?.capture === n;
}
// ───────── Keyboard ─────────

function modBit(key: string): number {
  if (key === "Shift") return 1;
  if (key === "Control") return 2;
  if (key === "Alt") return 4;
  if (key === "Meta") return 8;
  return 0;
}

/** code derived from the key name when the host does not know the physical key (tests, screen readers, on-screen keyboards): letters KeyA, digits Digit1, Space, modifiers ShiftLeft …, common punctuation; other named keys use the key name; else "". */
export function codeOf(key: string): string {
  if (key.length === 1) {
    const c = key.charCodeAt(0);
    if (c >= 97 && c <= 122) return "Key" + String.fromCharCode(c - 32);
    if (c >= 65 && c <= 90) return "Key" + key;
    if (c >= 48 && c <= 57) return "Digit" + key;
    switch (key) {
      case " ": return "Space";
      case "-": return "Minus";
      case "=": return "Equal";
      case ",": return "Comma";
      case ".": return "Period";
      case "/": return "Slash";
      case ";": return "Semicolon";
      case "'": return "Quote";
      case "[": return "BracketLeft";
      case "]": return "BracketRight";
      case "\\": return "Backslash";
      case "`": return "Backquote";
    }
    return "";
  }
  if (key === "Shift" || key === "Control" || key === "Alt" || key === "Meta") return key + "Left";
  return key;
}

// Target of key events without focus: first element under the root (top of the UI mounted by render, like DOM body); else the root
function bodyOf(root: number): number {
  const layer = inputState().layer;
  for (let c = D.firstChildOf(root); c !== 0; c = D.nextSiblingOf(c)) if (D.kindOf(c) !== 4 && c !== layer) return c;
  return root;
}

function activate(n: number, st: InputState, mods: number): void {
  const e = newEvent(ListenerMaskBit.Click, n, st.time, mods);
  // Keyboard activation is independent of a dismissed pointer sequence.
  e.pointerId = -1;
  dispatchEvent(ListenerMaskBit.Click, e, false);
}

/**
 * One key event (down: keydown, else keyup), dispatched to the focused node (else the top element of the UI) and bubbled. Held modifiers (Shift / Control / Alt / Meta)
 * are added to every later event (pointer events too). Before keydown, a non-modifier key adds focus-visible to the current focus (keyboard interaction heuristic).
 * Default actions when not preventDefault-ed: Tab (Shift+Tab) moves focus; ContextMenu key or Shift+F10 dispatches contextmenu on the target; on a non-disabled
 * focused button, Enter clicks on keydown, Space enters active: on keydown and clicks on keyup (not if keyup is preventDefault-ed).
 */
/** keydown flags from the platform's text input, above the modifier bits of the input record. */
import { KEY_PLATFORM, KEY_ASK, KEY_COMPOSING, KEY_DEFAULT_ONLY, KEY_LET_GO } from './key-flags.gen.js';
export { KEY_PLATFORM, KEY_ASK, KEY_COMPOSING, KEY_DEFAULT_ONLY, KEY_LET_GO };
/** The reply to a KEY_ASK keydown (lith:native:lapis editKeyReply): set by the native host when the real platform is active. */
let keyReply: ((token: number, handled: boolean) => void) | null = null;
export function setKeyReply(f: ((token: number, handled: boolean) => void) | null): void { keyReply = f; }
/** Clear held keys and cached modifiers when the window loses keyboard focus. */
export function clearHeldKeys(): void {
  const st = inputState();
  st.held.length = 0;
  st.mods = 0;
  // A held Space presses nothing once its keyup may never come.
  if (st.space !== 0 && D.isValid(st.space)) D.setNodeState(st.space, D.NodeState.Active, false);
  st.space = 0;
}

/**
 * A key from the platform or a test. `flags`: KEY_PLATFORM — the platform's text input already handled the key (an IME
 * composition, an editing command): the keydown is not cancelable and has no default action; KEY_ASK — the focus path has onKeyDown:
 * dispatch, reply `handled = defaultPrevented` with `token`, and leave the default to the platform (it comes back as KEY_DEFAULT_ONLY when
 * neither the app nor the text input wanted it); KEY_DEFAULT_ONLY — run the default action only (no second keydown); KEY_LET_GO —
 * the release of a key that was down when the window lost the keyboard (it is no click).
 */
export function keyEvent(root: number, down: boolean, key: string, mods: number, flags = 0, token = 0, authoritativeMods = false, code?: string): void {
  const st = inputState();
  if ((flags & KEY_DEFAULT_ONLY) !== 0) {
    // The asked keydown already updated the held keys and dispatched; only its default action is left
    if (down) {
      const f = activeElement();
      keyDefault(root, f, f !== 0 ? f : bodyOf(root), key, code ?? codeOf(key), authoritativeMods ? mods : (mods | st.mods), false, st);
    }
    return;
  }
  const bit = modBit(key);
  let m: number;
  if (authoritativeMods) {
    st.mods = mods;
    m = mods;
  } else {
    if (down) st.mods |= bit;
    else st.mods &= ~bit;
    m = mods | st.mods;
  }
  let repeat = false;
  const heldKey = key.length === 1 ? key.toLowerCase() : key;
  const at = st.held.indexOf(heldKey);
  if (down) {
    if (at >= 0) repeat = true;
    else st.held.push(heldKey);
    st.keyboard = true;
    const f0 = activeElement();
    if (bit === 0 && f0 !== 0 && !st.visible) {
      st.visible = true;
      D.setNodeState(f0, D.NodeState.FocusVisible, true);
    }
  } else if (at >= 0) st.held.splice(at, 1);
  const f = activeElement();
  const target = f !== 0 ? f : bodyOf(root);
  const ev = down ? ListenerMaskBit.KeyDown : ListenerMaskBit.KeyUp;
  const e = newEvent(ev, target, st.time, m);
  e.key = key;
  e.code = code ?? codeOf(key);
  e.repeat = repeat;
  if ((flags & KEY_PLATFORM) !== 0) e.cancelable = false;
  if ((flags & KEY_COMPOSING) !== 0) e.isComposing = true;
  dispatchEvent(ev, e, false);
  const session = getNativeSession();
  if (!session.disposed && session.keys.size > 0) {
    const inTextInput = textFieldOf(target) !== 0;
    session.inWindow(() => session.keys.dispatch({
      type: down ? 'keydown' : 'keyup',
      key: e.key,
      code: e.code,
      ctrlKey: (m & 2) !== 0,
      altKey: (m & 4) !== 0,
      shiftKey: (m & 1) !== 0,
      metaKey: (m & 8) !== 0,
      repeat: e.repeat,
      isComposing: e.isComposing === true,
      inTextInput,
      get defaultPrevented(): boolean { return e.defaultPrevented; },
      preventDefault(): void { e.preventDefault(); },
    }));
  }
  const go = !e.defaultPrevented;
  if (down && (flags & KEY_ASK) !== 0) {
    keyReply?.(token, !go);
    return;
  }
  if (down) {
    if ((flags & KEY_PLATFORM) !== 0) session.textFieldsBySlot[slotOf(target)]?.platformKey?.(key, m);
    else if (go && !e.isComposing) {
      // Where the focus is now: a listener may have moved it, and the key is then written there, as in a browser.
      const now = activeElement();
      keyDefault(root, now, now !== 0 ? now : bodyOf(root), key, e.code, m, repeat, st);
    }
  } else if (key === " " && st.space !== 0) {
    const sp = st.space;
    st.space = 0;
    if (D.isValid(sp)) D.setNodeState(sp, D.NodeState.Active, false);
    if (go && !e.isComposing && (flags & KEY_LET_GO) === 0 && activationKey(key, false, sp === f) === "click" && isButton(f)) activate(sp, st, m);
  }
}
// aria-disabled buttons stay in tab order but Enter / Space do not activate them
function hasActivationRole(node: number): boolean {
  const role = D.getAttribute(node, "role");
  return role !== null && activates(role);
}
function isButton(f: number): boolean {
  return f !== 0 && D.isValid(f) && hasActivationRole(f) && (D.nodeState(f) & 16) === 0 && !ariaDisabled(f);
}
/** keydown default actions: the focused field's key handling, copy hooks, Tab, Escape, the context-menu key, button activation. */
function keyDefault(root: number, f: number, target: number, key: string, code: string, m: number, repeat: boolean, st: InputState): void {
  const button = isButton(f), action = activationKey(key, true, false);
  const field = getNativeSession().textFieldsBySlot[slotOf(target)];
  if (field !== undefined && D.isValid(target) && field.key(key, m, code)) return;
  if ((m & 10) !== 0 && key.toLowerCase() === "c") for (const hook of [...getNativeSession().copyHooks]) if (hook()) return;
  const inField = textFieldOf(target) !== 0;
  if (key === "Tab") moveFocus(root, (m & 1) !== 0);
  else if (key === "ContextMenu" || (key === "F10" && (m & 1) !== 0)) {
    const c = newEvent(ListenerMaskBit.ContextMenu, target, st.time, m);
    anchorContextMenu(c, target);
    dispatchEvent(ListenerMaskBit.ContextMenu, c, false);
  } else if ((button || isLink(f)) && action === "click") activate(f, st, m);
  else if (button && action === "arm") {
    if (!repeat) {
      st.space = f;
      D.setNodeState(f, D.NodeState.Active, true);
    }
  } else if (!inField && !(key === " " && f !== 0 && hasActivationRole(f))) {
    // Keyboard scrolling of containers: search outward from the focus (else the target of the last pointer press); keys in inputs do not scroll, nor Space on a button
    // (including aria-disabled ones).
    const o = st.origin;
    keyboardScroll(f !== 0 ? f : o !== 0 && D.isValid(o) ? o : target, key, m);
  }
}
