import { EditKind as K } from "../protocol/ui-commit.gen.js";
// Selection of static text: shares the geometry snapshot with inputs
// (ui/text_geometry.rs, queried through the text* functions of lith:native:lapis). T1 owns the selection; a position is (text node, UTF-16 offset in the displayed text of its paragraph).
// On by default on native; `select-*` decides which text is selectable (record field userSelect, inherited as in CSS; inside an input it is the input's own selection; buttons default to none).
// A selection may span paragraphs and blocks (each end in its own paragraph, paragraphs between are selected whole, compared in document order). Highlights are compositor layers (EditLayer, attached to the group of each paragraph's
// geometry coordinate system, moving with scroll and animation), not positioned nodes in the top layer. One selection per window (as in the DOM): focusing an input clears the static selection.
import { getNativeHost, getNativeSession } from "../native/native.js";
import * as D from "../native/session.js";
import * as I from "./input.js";
import * as O from "../window/geometry.js";
import { activates } from "../../a11y/roles.js";
import type { TouchSelection } from "./touch-selection.js";

/** Subset of DOM Selection (nodes are handles: text nodes, offsets in the displayed text of their paragraph). */
export interface TextSelection {
  readonly anchorNode: number;
  readonly anchorOffset: number;
  readonly focusNode: number;
  readonly focusOffset: number;
  readonly isCollapsed: boolean;
  readonly rangeCount: number;
  toString(): string;
  removeAllRanges(): void;
  collapse(node: number, offset: number): void;
  extend(node: number, offset: number): void;
  selectAllChildren(node: number): void;
}

/** Selection color (0xRRGGBBAA): theme token `selection` (set by the adapter) or the default. */
export function setSelectionColor(c: number): void {
  const st = selection(); st.color = c >>> 0; }

export class SelectionState {
  color = 0x3478f659;
  /** null: undecided (decided on first use by whether the host has geometry queries; the Node host does not) */
  enabled = true;
  anchorNode = 0;
  anchor = 0;
  focusNode = 0;
  focus = 0;
  active = false;
  drag = false;
  /** group whose layer was drawn last time to its signature */
  drawn = new Map<number, string>();
  copied = "";
  /** Handles and bar (touch-selection.ts), made by the window's first finger. */
  touch: TouchSelection | undefined;
}
export function selection(): SelectionState {
  const owner = getNativeSession();
  if (!owner.selection) {
    owner.selection = new SelectionState();
    I.watchFocus(() => {
      if (I.textFieldOf(I.activeElement()) !== 0) clearTextSelection();
    });
  }
  return owner.selection;
}

export function setTextSelection(on: boolean): void {
  const st = selection();
  st.enabled = on;
  if (!on) clearTextSelection();
}
export function textSelectionEnabled(): boolean {
  return selection().enabled;
}

export function clearTextSelection(): void {
  const st = selection();
  st.active = false;
  st.drag = false;
  st.anchorNode = st.focusNode = 0;
}

/** Whether a text leaf is selectable: not with `user-select: none` (including the button UA default); text inside an input is that input's own selection. A button is an element with an activation role
 *  (the headless Button is a View with role=button); without an explicit `select-*` its text is not selectable (like a browser `<button>`). */
export function selectable(leaf: number): boolean {
  if (leaf === 0 || !D.isValid(leaf)) return false;
  let button = false;
  for (let n = D.parentOf(leaf); n !== 0; n = D.parentOf(n)) {
    const k = D.kindOf(n);
    if (k === 7 || k === 8 || I.textField(n) !== undefined) return false;
    const role = D.getAttribute(n, "role");
    if (role !== null && activates(role)) button = true;
  }
  const value = getNativeHost().userSelectOf(leaf);
  return value !== 1 && !(value === 0 && button);
}

/** Text leaf of the hit element (no leaf on the pointer chain: the <Text> element itself was hit); 0 if not selectable. */
export function leafOf(target: number): number {
  if (target === 0 || !D.isValid(target)) return 0;
  let leaf = 0;
  if (D.kindOf(target) === 4) leaf = target;
  else for (let c = D.firstChildOf(target); c !== 0; c = D.nextSiblingOf(c)) if (D.kindOf(c) === 4) { leaf = c; break; }
  return selectable(leaf) ? leaf : 0;
}

/** Window coordinates to paragraph offset (geometry is in the local coordinates of the parent of the paragraph's head node). */
export function offsetAt(text: number, x: number, y: number): number {
  const parent = D.parentOf(text);
  const origin = O.screenOrigin(parent);
  return getNativeHost().textClosest(text, x - origin[0]!, y - origin[1]!);
}

/** Document order (pre-order): < 0 if a comes before b. */
export function order(a: number, b: number): number {
  if (a === b) return 0;
  const chain = (n: number): number[] => { const out: number[] = []; for (let c = n; c !== 0 && D.isValid(c); c = D.parentOf(c)) out.unshift(c); return out; };
  const ca = chain(a), cb = chain(b);
  let i = 0;
  while (i < ca.length && i < cb.length && ca[i] === cb[i]) i++;
  if (i === ca.length) return -1; // a is an ancestor of b
  if (i === cb.length) return 1;
  for (let c = ca[i]!; c !== 0; c = D.nextSiblingOf(c)) if (c === cb[i]) return -1;
  return 1;
}

/** Head leaf of the paragraph (paragraph geometry hangs on it; inline pieces of one paragraph map through textRuns). */
export function headOf(leaf: number): number {
  const runs = getNativeHost().textRuns(leaf);
  return runs.length >= 3 && runs[0]! !== 0 ? runs[0]! : leaf;
}

/** The anchor comes before the focus. */
export function forward(): boolean {
  const st = selection(), o = order(st.anchorNode, st.focusNode);
  return o < 0 || (o === 0 && st.anchor <= st.focus);
}

/** Selection ends in document order: [startNode, startOff, endNode, endOff]. */
function ordered(): [number, number, number, number] {
  const st = selection();
  if (forward()) return [st.anchorNode, st.anchor, st.focusNode, st.focus];
  return [st.focusNode, st.focus, st.anchorNode, st.anchor];
}

/** Paragraphs covered by the selection (document order): [head, from, to]*. Across blocks, middle paragraphs are whole; `user-select: none` ones are skipped. */
export function paragraphs(): [number, number, number][] {
  const st = selection();
  if (!st.active || !D.isValid(st.anchorNode) || !D.isValid(st.focusNode)) return [];
  const [sn, so, en, eo] = ordered();
  const sh = headOf(sn), eh = headOf(en);
  if (sh === eh) return so === eo ? [] : [[sh, so, eo]];
  const out: [number, number, number][] = [];
  const seen = new Set<number>();
  let inside = false;
  const walk = (n: number): boolean => {
    for (let c = D.firstChildOf(n); c !== 0; c = D.nextSiblingOf(c)) {
      if (D.kindOf(c) === 4) {
        const h = headOf(c);
        if (seen.has(h)) continue;
        if (h === sh) { inside = true; seen.add(h); out.push([h, so, getNativeHost().textParagraph(h).length]); continue; }
        if (h === eh) { seen.add(h); if (inside) out.push([h, 0, eo]); return true; }
        if (inside && selectable(c)) { seen.add(h); out.push([h, 0, getNativeHost().textParagraph(h).length]); }
      } else if (walk(c)) return true;
    }
    return false;
  };
  walk(I.inputState().root);
  return out.filter(([, a, b]) => b > a);
}

/** The outermost `select-all` element around the leaf, selected as a whole; 0 = none. */
export function wholeOf(leaf: number): number {
  let all = 0;
  for (let n = D.parentOf(leaf); n !== 0 && D.isValid(n) && getNativeHost().userSelectOf(n) === 3; n = D.parentOf(n)) all = n;
  return all;
}

/** Default pointer action (kind 0 press, 1 drag, 2 release): returns whether it was handled. */
export function textSelectionPointer(kind: number, target: number, x: number, y: number, detail: number, mods: number): boolean {
  const st = selection();
  if (!textSelectionEnabled()) return false;
  if (kind === 2) {
    const was = st.drag;
    st.drag = false;
    return was;
  }
  if (kind === 1) {
    if (!st.drag || !D.isValid(st.anchorNode)) return false;
    const leaf = leafOf(target);
    const node = leaf !== 0 ? leaf : st.focusNode;
    const pos = offsetAt(node, x, y);
    if (node !== st.focusNode || pos !== st.focus) { st.focusNode = node; st.focus = pos; }
    return true;
  }
  const leaf = leafOf(target);
  if (leaf === 0) {
    clearTextSelection();
    return false;
  }
  const pos = offsetAt(leaf, x, y);
  // select-all: one click selects the whole block (the outermost element with all)
  const all = wholeOf(leaf);
  if (all !== 0) selectAll(all);
  else if ((mods & 1) !== 0 && st.active) { st.focusNode = leaf; st.focus = pos; }
  else if (detail >= 3) {
    st.anchorNode = st.focusNode = leaf; st.anchor = 0; st.focus = getNativeHost().textParagraph(leaf).length;
  } else if (detail === 2) {
    const r = getNativeHost().textWordAt(leaf, pos);
    st.anchorNode = st.focusNode = leaf; st.anchor = r[0] ?? pos; st.focus = r[1] ?? pos;
  } else {
    st.anchorNode = st.focusNode = leaf; st.anchor = pos; st.focus = pos;
  }
  st.active = true;
  st.drag = detail < 2 && all === 0;
  return true;
}

function leaves(node: number): number[] {
  const out: number[] = [];
  const walk = (n: number): void => { for (let c = D.firstChildOf(n); c !== 0; c = D.nextSiblingOf(c)) { if (D.kindOf(c) === 4) { if (selectable(c)) out.push(c); } else walk(c); } };
  if (D.kindOf(node) === 4) { if (selectable(node)) out.push(node); } else walk(node);
  return out;
}
export function selectAll(node: number): void {
  const st = selection();
  const ls = leaves(node);
  if (ls.length === 0) { clearTextSelection(); return; }
  const last = ls[ls.length - 1]!;
  st.anchorNode = ls[0]!; st.anchor = 0; st.focusNode = last; st.focus = getNativeHost().textParagraph(last).length; st.active = true;
}
export function selectRange(anchorNode: number, anchor: number, focusNode: number, focus: number): void {
  const st = selection();
  st.anchorNode = anchorNode; st.anchor = anchor; st.focusNode = focusNode; st.focus = focus; st.active = true;
}
/** Make the start (else the end) of the selection the end that moves. */
export function moveEnd(start: boolean): void {
  const [sn, so, en, eo] = ordered();
  if (start) selectRange(en, eo, sn, so); else selectRange(sn, so, en, eo);
}
/** Everything selectable in `node` is selected. */
export function covers(node: number): boolean {
  const ls = leaves(node), [sn, so, en, eo] = ordered();
  if (ls.length === 0) return true;
  const first = headOf(ls[0]!), last = headOf(ls[ls.length - 1]!);
  const before = order(headOf(sn), first), after = order(headOf(en), last);
  return (before < 0 || (before === 0 && so === 0)) && (after > 0 || (after === 0 && eo >= getNativeHost().textParagraph(last).length));
}

/** Selected plain text (displayed text with collapsed whitespace; newlines between paragraphs). */
export function selectedText(): string {
  return paragraphs().map(([h, a, b]) => getNativeHost().textParagraph(h).substring(a, b)).join("\n");
}

/** Cmd / Ctrl+C (when no input handles it): writes to the clipboard. */
export function copyTextSelection(): boolean {
  const t = selectedText();
  if (t.length === 0) return false;
  return getNativeSession().segments.edit(K.Clipboard, 0, 0, 0, 0, 0, 0, 0, "", t).values[0] === 1;
}

/** After layout: sends the selection rects of each paragraph as compositor layers to the group of its geometry (EditLayer); removes them from groups no longer selected. Does not change nodes (no relayout). */
export function decorateTextSelection(): boolean {
  const st = selection();
  if (st.enabled !== true && st.drawn.size === 0) return false;
  const next = new Map<number, string>();
  for (const [h, a, b] of paragraphs()) {
    const parent = D.parentOf(h);
    if (parent === 0) continue;
    const rects = getNativeHost().textSelectionRects(h, a, b);
    if (rects.length === 0) continue;
    const sig = rects.join(",") + "#" + st.color;
    next.set(parent, sig);
    if (st.drawn.get(parent) !== sig) getNativeHost().editStaticLayer(parent, rects, st.color);
  }
  for (const parent of st.drawn.keys()) if (!next.has(parent) && D.isValid(parent)) getNativeHost().editStaticLayer(parent, [], 0);
  st.drawn = next;
  // the Copy item of the native context menu must know whether there is a static selection (T0 reads a snapshot)
  const text = next.size > 0 ? selectedText() : "";
  if (text !== st.copied) { st.copied = text; getNativeSession().segments.edit(K.Clipboard, 0, 1, 0, 0, 0, 0, 0, "", text); }
  return false;
}

/** DOM Selection subset (native handle form; `window.getSelection()` wraps it into element form in the adapter). */
export function getSelection(): TextSelection {
  const st = selection();
  return {
    get anchorNode(): number { return st.active ? st.anchorNode : 0; },
    get anchorOffset(): number { return st.active ? st.anchor : 0; },
    get focusNode(): number { return st.active ? st.focusNode : 0; },
    get focusOffset(): number { return st.active ? st.focus : 0; },
    get isCollapsed(): boolean { return !st.active || (st.anchorNode === st.focusNode && st.anchor === st.focus); },
    get rangeCount(): number { return st.active ? 1 : 0; },
    toString: (): string => selectedText(),
    removeAllRanges: (): void => clearTextSelection(),
    collapse: (node: number, offset: number): void => { st.anchorNode = st.focusNode = node; st.anchor = st.focus = offset; st.active = node !== 0; },
    extend: (node: number, offset: number): void => { if (st.active && node !== 0) { st.focusNode = node; st.focus = offset; } },
    selectAllChildren: (node: number): void => { selectAll(node); },
  };
}
