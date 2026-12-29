import { platform } from "lith:process";
import type { Attachment } from "../../runtime/attachments.js";
import type { Element } from "../../dom/dom-types.js";
import { defer, effect } from "../../signals/index.js";
import { nativeNode } from "../../native.js";
import * as D from "./session.js";
import * as I from "../input/input.js";
import * as S from "../input/selection.js";
import { EditKind as K, OpenKind } from "../protocol/ui-commit.gen.js";
import { EditSessionClient } from "./surface-client.js";
import { getNativeSession, getNativeHost } from "./native.js";
import { Theme } from "../../styling/theme.js";
import { ResizeObserver } from "../window/resize.js";
import { parseColor } from "../../styling/color.js";
import { contentLimit, scrollIntoView, scrollBy, scrollTop } from "../input/scroll.js";
import type { LeafId, AtomId, Point, SurfaceSelection, TransferItem, SurfaceBatch } from "../protocol/edit-segment.js";

export interface SurfaceRect { x: number; y: number; width: number; height: number }
export interface SurfaceOptions {
  ssot?: boolean;
  keymap?: readonly { key: string; mods: number; local: boolean }[];
  pairs?: readonly { open: string; close: string }[];
  caretColor?: number;
  selectionColor?: number;
  /** The text can be selected and copied, not edited; no on-screen keyboard comes up. Fixed for the life of the surface. */
  readOnly?: boolean;
  /** A hint is shown where the text of the empty line with the caret begins. Native draws the caret beside it, in the margin, as in an empty
   *  <Input> with a placeholder. A browser draws its own caret: no effect there. Read reactively. */
  hintShown?: () => boolean;
}
export function nodeId(element: Element): number {
  return nativeNode(element);
}
export function leafId(element: Element): LeafId {
  for (let n = D.firstChildOf(nodeId(element)); n; n = D.nextSiblingOf(n)) if (D.kindOf(n) === 4) return n;
  throw new Error("expected a Text element containing a text leaf");
}
function rect(r: number[], i: number): SurfaceRect {
  return { x: r[i]!, y: r[i+1]!, width: r[i+2]!, height: r[i+3]! };
}
export class EditableSurfaceSession {
  private client = new EditSessionClient(0, OpenKind.Document);
  private get sid(): number { return this.client.sid; }
  private root = 0;
  private reveal: Point | null = null;
  /** A scroll to the caret on its way. What it brings into the page is laid out anew, so there it looks again. */
  private landing: { from: number; to: number; frames: number } | null = null;
  private looks = 0;
  // Observing starts over each time: one report after the next layout.
  private readonly laidOut = new ResizeObserver(() => {
    this.laidOut.disconnect();
    const at = this.reveal;
    if (!at || !this.sid || !D.isValid(this.root) || !D.isValid(at.leaf)) return;
    const outer = getNativeHost().scrollTarget(this.root), from = scrollTop(outer), by = this.bring(at);
    const to = by ? Math.max(0, Math.min(from + by, contentLimit(outer, 1))) : from;
    if (Math.abs(to - from) > 1 && this.looks--) this.landing = { from, to, frames: 4 };
    else this.reveal = null;
  });
  private land(): void {
    const landing = this.landing;
    if (!landing) return;
    const at = D.isValid(this.root) ? scrollTop(getNativeHost().scrollTarget(this.root)) : -1;
    if (Math.abs(at - landing.from) <= 1 && landing.frames--) return;
    this.landing = null;
    // Anywhere else, someone scrolled since: the page is where they want it.
    if (Math.abs(at - landing.to) <= 1) this.laidOut.observe(this.root);
    else this.reveal = null;
  }
  private dragging = false;
  private shown = true;
  private marked = false;
  private dragGranularity = 1;
  private rev = 0;
  private sel: SurfaceSelection | null = null;
  private touchAnchor: Point | null = null;
  private tracked = false;
  private readonly listeners = new Set<(batch: SurfaceBatch) => void>();
  private readonly options: SurfaceOptions;
  constructor(options: SurfaceOptions) { this.options = { ...options }; }
  listen(receive: (batch: SurfaceBatch) => void): () => void {
    this.listeners.add(receive);
    return () => { this.listeners.delete(receive); };
  }
  private pump(force = false): void {
    if (!this.sid || (!force && !this.listeners.size && !this.tracked)) return;
    const b = this.client.channel.pollSurface(this.sid);
    if (!b) return;
    this.rev = b.rev;
    this.sel = b.selection;
    this.marked = b.composing !== null;
    for (const i of b.intents) if (i.kind === "key" && !i.code) i.code = I.codeOf(i.key);
    for (const fn of [...this.listeners]) fn(b);
  }
  private open(): boolean {
    if (this.sid) return true;
    if (!this.root || !D.isValid(this.root)) return false;
    if (!this.client.open()) return false;
    if (this.options.ssot) this.setSsot(true);
    for (const k of this.options.keymap ?? []) this.client.bind(k.key, k.mods, k.local);
    for (const p of this.options.pairs ?? []) this.client.channel.queueEdit(K.PairRules, this.sid, 0, 0, 0, 0, 0, 0, p.open, p.close);
    if (I.inputState().focus === this.root) this.client.focus(true);
    return true;
  }
  setSsot(enabled: boolean): void {
    this.options.ssot = enabled;
    if (this.sid) this.client.channel.queueEdit(K.IntentMode, this.sid, +enabled);
  }
  private endDrag(): void {
    this.dragging = false;
    this.dragGranularity = 1;
    I.releasePointerCapture(this.root);
  }
  private pointer(kind: number, x: number, y: number, detail: number, mods: number): boolean {
    if (kind === 2) { this.endDrag(); return true; }
    if (kind !== 0 && !this.dragging) return false;
    if (!this.open()) return false;
    if (kind === 0) {
      const granularity = detail >= 3 ? 3 : detail === 2 ? 2 : 1;
      const extend = (mods & 1) !== 0 && granularity === 1;
      this.dragGranularity = granularity;
      this.dragging = true;
      if (I.pointerTrack(I.inputState().primaryId).type !== "touch") I.setPointerCapture(this.root);
      return this.client.pointer(kind, x, y, granularity, extend);
    }
    const scroll = this.client.channel.edit(K.Geometry, this.root, 4, 0, 0, y).values;
    if (scroll.length) scrollBy(scroll[0]!, { top: scroll[1]! });
    return this.client.pointer(kind, x, y, this.dragGranularity, true);
  }
  attach(element: Element): void {
    if (this.root) throw new Error("surface already mounted");
    const root = nodeId(element);
    this.root = root;
    this.client = new EditSessionClient(root, this.options.readOnly === true ? OpenKind.ReadOnlyDocument : OpenKind.Document);
    // Keep displayed whitespace and IME UTF-16 offsets in the same coordinate space.
    const whitespace = D.styleOf("whitespace-pre-wrap");
    D.setStyleFlag(root, whitespace, true);
    if (D.getAttribute(root, "tabindex") === null) D.setAttribute(root, "tabindex", "0");
    // Caret and selection follow the theme tokens, like an <Input>; explicit options win.
    let caret = 0xff, selection = 0x3478f659;
    effect(() => {
      const color = (token: "caret" | "selection", fallback: number): number => {
        const value = parseColor(Theme.color(token));
        return value < 0 ? fallback : value;
      };
      caret = this.options.caretColor ?? color("caret", 0xff);
      selection = this.options.selectionColor ?? color("selection", 0x3478f659);
    });
    let hint = false;
    effect(() => {
      const shown = this.options.hintShown?.() ?? false;
      if (shown !== hint) { hint = shown; getNativeHost().requestFrame(); }
    });
    const pump = (): void => { this.land(); this.pump(); };
    const stop = I.registerEditHost({ frame: pump, prepare: () => {
      if (this.open()) this.client.appearance(this.shown ? caret : 0, this.shown ? selection : 0, 2 / (I.inputState().scale || 1), undefined, false, hint);
    } });
    const field = I.registerTextField(root, {
      key: (key, mods, code) => key !== "Tab" && this.open() && this.client.key(key, mods, code),
      pointer: (kind, x, y, detail, mods) => this.pointer(kind, x, y, detail, mods),
      ime: (op, text, a, b, c, d) => { if (this.open()) this.client.ime(op, text, a, b, c, d); },
      composing: () => this.marked,
      touch: this.surfaceTouch(),
    });
    const unwatchCapture = I.watchCaptureCancellation(node => { if (node === root) this.endDrag(); });
    const watch = I.watchFocus(() => {
      if (this.sid) this.client.focus(I.inputState().focus === root);
      else if (I.inputState().focus === root) this.open();
    });
    defer(() => {
      unwatchCapture();
      if (this.dragging) this.endDrag();
      watch(); field(); stop();
      if (D.isValid(root)) D.setStyleFlag(root, whitespace, false);
      this.client.close();
      this.root = 0;
      this.rev = 0;
      this.sel = this.touchAnchor = null;
      this.tracked = false;
      this.reveal = this.landing = null;
    });
  }
  commit(baseRev: number): boolean {
    const ok = this.open() && this.client.commit(baseRev);
    if (ok && baseRev > this.rev) this.rev = baseRev;
    return ok;
  }
  setSelection(baseRev: number, sel: SurfaceSelection): boolean {
    if (!this.open()) return false;
    const ok = this.client.select(baseRev, sel);
    if (ok) {
      if (baseRev > this.rev) this.rev = baseRev;
      this.sel = sel;
    }
    return ok;
  }
  // The root is often taller than its viewport: bringing it into view would scroll away what sits above it.
  focus(): void { if (this.root) I.focus(this.root, undefined, true); }
  bindKey(key: string, mods: number, local: boolean): void {
    if (this.sid) this.client.bind(key, mods, local);
  }
  setHistory(canUndo: boolean, canRedo: boolean): void {
    if (this.sid) this.client.channel.queueEdit(K.History, this.sid, +canUndo, 0, +canRedo);
  }
  selectionVisible(visible: boolean): void { this.shown = visible; }
  pairsEnabled(enabled: boolean): void {
    if (this.sid) this.client.channel.queueEdit(K.PairsEnabled, this.sid, +enabled);
  }
  writeText(text: string): boolean { return this.client.channel.edit(K.Clipboard, 0, 0, 0, 0, 0, 0, 0, "", text).values[0] === 1; }
  readText(): string { return getNativeHost().clipboardReadText(); }
  hasFocus(): boolean { return !!this.root && I.inputState().focus === this.root; }
  origin(): number[] { return this.client.channel.edit(K.Geometry, this.root, 3).values; }
  flush(): void { this.pump(); }
  counters(): number[] { return this.client.channel.edit(K.Counters).values; }
  readonly composition = { commit: (): void => {
    if (this.sid) this.client.ime(2, "", 0, 0, -1, -1);
  } };
  transfer(kind: "paste" | "drop", items: TransferItem[]): void {
    if (!this.open()) return;
    for (const i of items) this.client.channel.queueEdit(K.Item, this.sid, 0, 0, 0, 0, 0, 0, i.mime, i.data);
    this.client.channel.edit(K.Transfer, this.sid, +(kind === "drop"));
  }
  leafRects(leaf: LeafId, from: number, to: number): SurfaceRect[] {
    const result: SurfaceRect[] = [];
    const r = this.client.channel.edit(K.Geometry, this.sid, 1, 0, leaf, 0, from, to).values;
    for (let i = 0; i < r.length; i += 4) result.push(rect(r, i));
    return result;
  }
  caretRect(point: Point): SurfaceRect | null {
    const r = this.client.channel.edit(K.Geometry, this.sid, 0, 0, point.leaf, 0, point.offset).values;
    return r.length ? rect(r, 0) : null;
  }
  hitTest(x: number, y: number): Point | AtomId | null {
    const h = this.client.channel.edit(K.Geometry, this.sid, 2, 0, x, y).values;
    return h.length === 2 ? { leaf: h[0]!, offset: h[1]! } : h[0] ?? null;
  }
  /** Brings the caret line into view after the next layout, so that a line made in this frame counts. */
  scrollIntoView(point: Point): void {
    if (!this.root) return;
    this.reveal = point;
    this.landing = null;
    this.looks = 2;
    this.laidOut.observe(this.root);
  }
  /** How far the page scrolls down for it. */
  private bring(point: Point): number {
    const host = getNativeHost(), gap = 8;
    const outer = host.scrollTarget(this.root), line = D.parentOf(point.leaf);
    // A scroller inside the document, such as a wide table. An empty line has no box of its own: its block has.
    if (host.scrollTarget(line) !== outer) {
      scrollIntoView(D.nodeH(line) ? line : D.parentOf(line), { block: "nearest", inline: "nearest" });
      return 0;
    }
    const caret = this.caretRect(point);
    if (!caret) return 0;
    let moved = 0;
    const [x, y] = this.origin();
    let left = caret.x + x!, top = caret.y + y!;
    const past = (at: number, size: number, from: number, room: number): number =>
      at < from + gap ? at - from - gap : Math.max(0, at + size + gap - from - room);
    // By the caret and not by its paragraph, which can be taller than the window.
    for (let node = outer; node; node = host.scrollTarget(D.parentOf(node))) {
      const [nx, ny] = this.client.channel.edit(K.Geometry, node, 3).values;
      const by = { left: past(left, caret.width, nx!, D.nodeW(node)), top: past(top, caret.height, ny!, D.nodeH(node)) };
      if (by.left || by.top) scrollBy(node, by);
      if (node === outer) moved = by.top;
      left -= by.left; top -= by.top;
    }
    return moved;
  }
  private surfaceTouch(): I.TouchField {
    return {
      state: (): I.TouchFieldState | undefined => {
        this.tracked = true;
        if (!this.sid || this.marked || !D.isValid(this.root) || !this.sel) return undefined;
        const [ox = 0, oy = 0] = this.origin();
        const readOnly = this.options.readOnly === true;
        if ("node" in this.sel) {
          const n = this.sel.node;
          if (!n || !D.isValid(n)) return undefined;
          const x = I.originOf(n, 0), y = I.originOf(n, 1), w = D.nodeW(n), h = D.nodeH(n);
          return { key: this.root + ":n:" + n, collapsed: false, readOnly, password: false, all: false, start: { x, y, height: h }, end: { x: x + w, y, height: h }, startNode: n, endNode: n };
        }
        const { anchor, head } = this.sel;
        if (!D.isValid(anchor.leaf) || !D.isValid(head.leaf)) return undefined;
        const collapsed = anchor.leaf === head.leaf && anchor.offset === head.offset;
        const cmp = S.order(anchor.leaf, head.leaf), forward = cmp < 0 || (cmp === 0 && anchor.offset <= head.offset);
        const first = forward ? anchor : head, last = forward ? head : anchor;
        let start: I.TouchFieldCaret, end: I.TouchFieldCaret;
        if (collapsed) {
          const c = this.caretRect(first);
          if (!c) return undefined;
          start = end = { x: ox + c.x, y: oy + c.y, height: c.height };
        } else {
          const same = first.leaf === last.leaf;
          const r0 = (same ? this.leafRects(first.leaf, first.offset, last.offset)[0] : undefined) ?? this.caretRect(first);
          if (!r0) return undefined;
          start = { x: ox + r0.x, y: oy + r0.y, height: r0.height };
          const rs1 = last.offset > 0 ? this.leafRects(last.leaf, same ? first.offset : 0, last.offset) : [];
          const r1 = rs1[rs1.length - 1];
          if (r1) end = { x: ox + r1.x + r1.width, y: oy + r1.y, height: r1.height };
          else {
            const c1 = this.caretRect(last);
            if (!c1) return undefined;
            end = { x: ox + c1.x, y: oy + c1.y, height: c1.height };
          }
        }
        const [firstLeaf, lastLeaf] = surfaceEnds(this.root);
        const empty = firstLeaf === 0 || (firstLeaf === lastLeaf && leafLength(firstLeaf) === 0);
        const all = empty || (!collapsed && first.leaf === firstLeaf && first.offset === 0 && last.leaf === lastLeaf && last.offset >= leafLength(lastLeaf));
        return { key: this.root + ":" + first.leaf + ":" + first.offset + ":" + last.leaf + ":" + last.offset, collapsed, readOnly, password: false, all, start, end, startNode: first.leaf, endNode: last.leaf };
      },
      beginWord: (): void => { this.tracked = true; this.pump(true); },
      beginHandle: (part: "start" | "end"): void => {
        this.tracked = true;
        this.pump(true);
        if (!this.sel || !("anchor" in this.sel)) { this.touchAnchor = null; return; }
        const { anchor, head } = this.sel, cmp = S.order(anchor.leaf, head.leaf);
        const forward = cmp < 0 || (cmp === 0 && anchor.offset <= head.offset);
        this.touchAnchor = part === "start" ? (forward ? head : anchor) : (forward ? anchor : head);
      },
      dragTo: (x: number, y: number, word: boolean): void => {
        if (!this.open()) return;
        if (word) { this.client.pointer(1, x, y, 2, true); this.pump(true); return; }
        const anchor = this.touchAnchor;
        if (!anchor || !D.isValid(anchor.leaf)) return;
        const [ox = 0, oy = 0] = this.origin();
        const hit = this.hitTest(x - ox, y - oy);
        if (hit === null || typeof hit === "number" || (hit.leaf === anchor.leaf && hit.offset === anchor.offset)) return;
        if (this.client.select(this.rev, { anchor, head: hit })) { this.sel = { anchor, head: hit }; this.pump(true); }
      },
      action: (kind: "cut" | "copy" | "paste" | "all"): void => {
        if (!this.open()) return;
        const mod = platform === "darwin" || platform === "ios" ? 8 : 2;
        const [k, code] = kind === "cut" ? ["x", "KeyX"] : kind === "copy" ? ["c", "KeyC"] : kind === "paste" ? ["v", "KeyV"] : ["a", "KeyA"];
        const bound = this.options.keymap?.find(b => b.key.toLowerCase() === k && b.mods === mod);
        if (kind === "paste" && !(bound !== undefined ? !bound.local : false)) {
          this.transfer("paste", [{ mime: "text/plain", data: this.readText() }]);
        } else {
          this.client.key(k, mod, code);
        }
        this.pump(true);
      },
    };
  }
}
function leafLength(leaf: number): number {
  const host = getNativeHost(), runs = host.textRuns(leaf);
  for (let i = 0; i + 2 < runs.length; i += 3) if (runs[i] === leaf) return runs[i + 2]! - runs[i + 1]!;
  return host.textParagraph(leaf).length;
}
function surfaceEnds(root: number): readonly [number, number] {
  let first = 0, last = 0;
  const walk = (n: number): void => {
    for (let c = D.firstChildOf(n); c !== 0; c = D.nextSiblingOf(c)) {
      if (I.textFieldOf(c) !== root) continue;
      if (D.kindOf(c) === 4) { if (first === 0) first = c; last = c; }
      else walk(c);
    }
  };
  walk(root);
  return [first, last];
}
export function createEditableSurface(options: SurfaceOptions = {}): EditableSurfaceSession { return new EditableSurfaceSession(options); }
export function editable(session: EditableSurfaceSession): Attachment { return element => session.attach(element); }
export function interactive(): Attachment {
  return element => { defer(I.registerInteractive(nodeId(element))); };
}
export function atomic(): Attachment {
  return element => {
    const id = nodeId(element);
    getNativeSession().segments.queueEdit(K.Atomic, id, 1);
    defer(() => getNativeSession().segments.queueEdit(K.Atomic, id));
  };
}

export { layoutFlowchart } from "../../graphics/layout-flowchart.js";
export { layoutLatex } from "../../graphics/layout-math.js";
export type { DiagramNode, DiagramEdge, FlowchartLayout, MathGlyph, MathPath, MathLayout } from "../protocol/contract.js";
