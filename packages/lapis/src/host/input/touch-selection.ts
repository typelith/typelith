// Selecting static text with a finger or a pen, on the model the mouse uses (selection.ts). A long press selects the
// word under it and, held, extends word by word; then either end moves by its handle, across paragraphs, and the container
// scrolls when the finger reaches its edge. A tap elsewhere clears the selection the way it always did.
//
// Who wins a press: the compositor scrolls or drags once the finger moves 8 px, which cancels the press and with it the
// timer here. An element on the way with a long press of its own (press(), contextMenu()) claims it when the finger goes
// down. When the timer fires first the press is taken from the program (PointerCancel, so no click follows) and from the
// compositor (GestureAction::Claim, so no scroll follows).
import { platform } from "lith:process";
import { getNativeHost, getNativeSession } from "../native/native.js";
import * as D from "../native/session.js";
import * as I from "./input.js";
import * as O from "../window/geometry.js";
import * as S from "./selection.js";
import { contentLimit, scrollBy, scrollLeft, scrollTop } from "./scroll.js";
import { requestAnimationFrame } from "../window/raf.js";
import { isBarPart, SelectionOverlay, type Bounds, type Caret, type Part } from "./selection-overlay.js";

const LONG_PRESS_MS = 500, SLOP = 8, REACH = 24;
/** Auto-scroll: the zone at a container's edge and the speed at the edge itself (px/s). */
const EDGE = 48, SPEED = 900;
/** The bar stays away while the text moves under it. */
const SETTLE_MS = 150;
/** GestureAction::Claim (crates/lapis/src/wire.rs). */
const CLAIM = 4;
const HAPTIC_IMPACT_LIGHT = 1;

interface Waiting { readonly id: number; readonly press: number; readonly leaf: number; readonly field: number; readonly x: number; readonly y: number; readonly timer: number; readonly cancel: () => void }
interface Word { readonly node: number; readonly start: number; readonly end: number }
/** The finger that drives the selection: extending from a word, moving an end (held `dx`, `dy` away from the text), or on the bar. */
interface Hold { readonly id: number; readonly field: number; readonly word: Word | undefined; readonly part: Part | undefined; readonly dx: number; readonly dy: number; x: number; y: number; readonly x0: number; readonly y0: number; moved: boolean }

export class TouchSelection {
  private readonly session = getNativeSession();
  /** Made by the first selection a finger makes. */
  private overlay: SelectionOverlay | undefined;
  private readonly contacts = new Set<number>();
  private waiting: Waiting | undefined;
  private hold: Hold | undefined;
  /** The last press was a finger's: only then are there handles. */
  private active = false;
  private claimed = false;
  private scrolling = false;
  private scrolledAt = 0;
  private settle = 0;
  private still = true;
  private place = "";
  private scope = "";
  private whole = false;
  private menu = false;
  private menuKey = "";
  private dismissed = "";

  /** An element answers a long press of this contact itself. */
  claimLongPress(): void { this.claimed = true; }

  private activeField(): number {
    if (platform === "ios") return 0;
    const focused = I.activeElement(), field = focused !== 0 ? I.textFieldOf(focused) : 0;
    return field !== 0 && I.textField(field)?.touch !== undefined ? field : 0;
  }

  /** A contact goes down, before the program hears of it. True: it is on a handle or the bar and belongs here. */
  down(id: number, x: number, y: number, touch: boolean): boolean {
    this.disarm();
    this.claimed = false;
    const part = this.overlay?.hit(x, y);
    if (part === undefined) {
      this.active = touch;
      this.menu = false;
      this.dismissed = "";
      return false;
    }
    this.contacts.add(id);
    if (this.hold !== undefined) return true;
    const field = this.activeField(), editTouch = field !== 0 ? I.textField(field)?.touch : undefined;
    const editState = editTouch?.state();
    const handle = part === "start" || part === "end" ? part : undefined;
    const end = handle !== undefined
      ? (editState !== undefined && !editState.collapsed ? (handle === "start" ? editState.start : editState.end) : this.caret(handle))
      : undefined;
    if (handle !== undefined && end !== undefined) {
      if (editTouch !== undefined && editState !== undefined && !editState.collapsed) editTouch.beginHandle(handle);
      else S.moveEnd(handle === "start");
      this.overlay?.through(true);
    }
    this.overlay?.press(part);
    this.hold = {
      id, field: editTouch !== undefined ? field : 0, part, word: undefined, x, y, x0: x, y0: y, moved: false,
      dx: end === undefined ? 0 : end.x - x, dy: end === undefined ? 0 : end.y + end.height / 2 - y,
    };
    return true;
  }
  owns(id: number): boolean { return this.contacts.has(id); }

  move(id: number, x: number, y: number): void {
    const hold = this.hold;
    if (hold?.id !== id) return;
    hold.x = x;
    hold.y = y;
    if (isBarPart(hold.part)) {
      this.overlay?.press(this.overlay.hit(x, y) === hold.part ? hold.part : undefined);
      return;
    }
    if (!hold.moved && Math.hypot(x - hold.x0, y - hold.y0) < (hold.part === undefined ? SLOP : 1)) return;
    hold.moved = true;
    this.extend(hold);
    this.autoScroll();
  }

  end(id: number, canceled: boolean): void {
    this.contacts.delete(id);
    const hold = this.hold;
    if (hold?.id !== id) return;
    this.hold = undefined;
    this.overlay?.press(undefined);
    this.overlay?.through(false);
    if (canceled || hold.part === undefined || this.overlay?.hit(hold.x, hold.y) !== hold.part) return;
    if (hold.field !== 0) {
      const editTouch = D.isValid(hold.field) ? I.textField(hold.field)?.touch : undefined;
      if (editTouch === undefined) return;
      if (hold.part === "cut" || hold.part === "copy" || hold.part === "paste") {
        const before = editTouch.state()?.key ?? "";
        editTouch.action(hold.part);
        this.menu = false;
        if (hold.part === "copy") this.dismissed = editTouch.state()?.key ?? before;
      } else if (hold.part === "all") {
        editTouch.action("all");
        this.menu = false;
        this.dismissed = "";
      }
      this.session.requestFrame();
      return;
    }
    if (hold.part === "copy") {
      if (S.copyTextSelection()) S.clearTextSelection();
    } else if (hold.part === "all") S.selectAll(this.container());
  }

  /** The program has seen the contact go down on `target` and left it alone. */
  arm(id: number, press: number, target: number, x: number, y: number, cancel: () => void): void {
    if (this.claimed) return;
    const rawField = platform !== "ios" ? I.textFieldOf(target) : 0;
    const field = rawField !== 0 && I.isFocusable(rawField) && I.textField(rawField)?.touch !== undefined ? rawField : 0;
    const leaf = field === 0 && S.textSelectionEnabled() ? S.leafOf(target) : 0;
    if (field === 0 && leaf === 0) return;
    const timer = setTimeout(() => this.session.afterInput(() => { if (this.waiting === waiting) this.fire(); }), LONG_PRESS_MS) as unknown as number;
    const waiting: Waiting = { id, press, leaf, field, x, y, cancel, timer };
    this.waiting = waiting;
  }
  moved(x: number, y: number): void {
    const w = this.waiting;
    if (w !== undefined && Math.hypot(x - w.x, y - w.y) > SLOP) this.disarm();
  }
  disarm(): void {
    if (this.waiting === undefined) return;
    clearTimeout(this.waiting.timer);
    this.waiting = undefined;
  }

  private fire(): void {
    const w = this.waiting;
    this.waiting = undefined;
    if (w === undefined || this.session.disposed) return;
    if (w.field !== 0) {
      const editTouch = D.isValid(w.field) && I.isFocusable(w.field) ? I.textField(w.field)?.touch : undefined;
      if (editTouch === undefined) return;
      w.cancel();
      if (!D.isValid(w.field)) return;
      this.active = true;
      this.dismissed = "";
      I.inputState().keyboard = false;
      I.focusFromPointer(w.field);
      I.textPointer(0, w.field, w.x, w.y, 2, 0);
      I.textPointer(2, w.field, w.x, w.y, 0, 0);
      editTouch.beginWord();
      const st = editTouch.state();
      this.menu = st?.collapsed === true;
      this.menuKey = this.menu ? st!.key : "";
      this.contacts.add(w.id);
      this.hold = { id: w.id, field: w.field, word: undefined, part: undefined, dx: 0, dy: 0, x: w.x, y: w.y, x0: w.x, y0: w.y, moved: false };
      const host = getNativeHost();
      host.gestureCtl(w.field, CLAIM, w.press);
      if ((host.uxCapabilities() & 1) !== 0) host.haptic(HAPTIC_IMPACT_LIGHT);
      this.session.requestFrame();
      return;
    }
    if (S.leafOf(w.leaf) === 0) return;
    const head = S.headOf(w.leaf), whole = S.wholeOf(w.leaf), word = wordAt(head, w.x, w.y);
    if (whole === 0 && word === undefined) return;
    w.cancel();
    if (!D.isValid(head)) return;
    if (whole !== 0) S.selectAll(whole);
    else if (word !== undefined) S.selectRange(head, word.start, head, word.end);
    this.contacts.add(w.id);
    this.hold = { id: w.id, field: 0, word, part: undefined, dx: 0, dy: 0, x: w.x, y: w.y, x0: w.x, y0: w.y, moved: false };
    const host = getNativeHost();
    host.gestureCtl(D.parentOf(head), CLAIM, w.press);
    if ((host.uxCapabilities() & 1) !== 0) host.haptic(HAPTIC_IMPACT_LIGHT);
    this.session.requestFrame();
  }

  /** The text under the finger: the leaf it hits, else the one beside it in the paragraph's column, else the nearest offset of the current one. */
  private textAt(x: number, y: number): readonly [number, number] {
    const host = getNativeHost(), root = I.inputState().root, focus = S.getSelection().focusNode, column = D.parentOf(focus);
    const hit = (px: number): number => S.leafOf(I.filterHit(host.sceneHitTest(root, px, y)));
    const leaf = hit(x) || hit(O.screenPos(column, 0) + D.nodeW(column) / 2);
    const head = leaf !== 0 ? S.headOf(leaf) : focus;
    return [head, S.offsetAt(head, x, y)];
  }

  private extend(hold: Hold): void {
    if (hold.field !== 0) {
      if (!D.isValid(hold.field) || this.activeField() !== hold.field) return;
      I.textField(hold.field)?.touch?.dragTo(hold.x + hold.dx, hold.y + hold.dy, hold.part === undefined);
      return;
    }
    const s = S.getSelection();
    if (s.focusNode === 0 || !D.isValid(s.focusNode) || !D.isValid(s.anchorNode)) return;
    const [node, at] = this.textAt(hold.x + hold.dx, hold.y + hold.dy), word = hold.word;
    if (word === undefined) {
      // An end never meets the other one: there is always something selected to hold on to.
      if (hold.part !== undefined && (node !== s.anchorNode || at !== s.anchorOffset)) s.extend(node, at);
      return;
    }
    const range = getNativeHost().textWordAt(node, at), order = S.order(node, word.node);
    if (order < 0 || (order === 0 && at < word.start)) S.selectRange(word.node, word.end, node, range[0] ?? at);
    else S.selectRange(word.node, word.start, node, order === 0 && at <= word.end ? word.end : range[1] ?? at);
  }

  private autoScroll(): void {
    if (this.scrolling) return;
    this.scrolling = true;
    this.scrolledAt = 0;
    requestAnimationFrame(time => this.scrollStep(time));
  }
  private scrollStep(time: number): void {
    this.scrolling = false;
    const hold = this.hold;
    let focus = 0;
    if (hold !== undefined && hold.field !== 0) {
      const st = D.isValid(hold.field) ? I.textField(hold.field)?.touch?.state() : undefined;
      focus = st === undefined ? 0 : hold.part === "start" ? st.startNode : st.endNode;
    } else {
      focus = S.getSelection().focusNode;
    }
    if (hold === undefined || focus === 0 || !D.isValid(focus)) return;
    const dt = this.scrolledAt === 0 ? 16 : Math.min(50, time - this.scrolledAt);
    let left = 0, top = 0, scroller = 0;
    // The innermost container the finger is at the edge of that can still move that way.
    for (let n = nextScroller(focus); n !== 0 && scroller === 0; n = nextScroller(D.parentOf(n))) {
      const box = boxOf(n), window = I.inputState();
      const step = (at: number, lo: number, hi: number, now: number, limit: number): number => {
        const zone = Math.min(EDGE, (hi - lo) / 4), speed = at < lo + zone ? (at - lo) / zone - 1 : at > hi - zone ? (at - hi) / zone + 1 : 0;
        return speed < 0 && now <= 0 || speed > 0 && now >= limit - 0.5 ? 0 : Math.max(-1, Math.min(1, speed)) * SPEED * dt / 1000;
      };
      top = step(hold.y, Math.max(0, box.top), Math.min(window.height, box.bottom), scrollTop(n), contentLimit(n, 1));
      left = step(hold.x, Math.max(0, box.left), Math.min(window.width, box.right), scrollLeft(n), contentLimit(n, 0));
      if (left !== 0 || top !== 0) scroller = n;
    }
    if (scroller === 0) return;
    scrollBy(scroller, { left, top });
    this.extend(hold);
    this.scrolling = true;
    this.scrolledAt = time;
    requestAnimationFrame(next => this.scrollStep(next));
  }

  /** The first or the last edge of the selection, in the window. */
  private caret(part: "start" | "end"): Caret | undefined {
    const all = S.paragraphs(), p = part === "start" ? all[0] : all[all.length - 1];
    if (p === undefined) return undefined;
    const rects = getNativeHost().textSelectionRects(p[0], p[1], p[2]), parent = D.parentOf(p[0]);
    if (rects.length < 4) return undefined;
    const i = part === "start" ? 0 : rects.length - 4;
    const origin = O.screenOrigin(parent);
    return { x: origin[0]! + rects[i]! + (part === "end" ? rects[i + 2]! : 0), y: origin[1]! + rects[i + 1]!, height: rects[i + 3]! };
  }

  /** What Select all takes: the article or document both ends are in, else the innermost scroll container, else the window. */
  private container(): number {
    const { anchorNode, focusNode } = S.getSelection();
    let scroller = 0;
    for (let n = D.parentOf(anchorNode); n !== 0 && D.isValid(n); n = D.parentOf(n)) {
      if (!I.isInside(focusNode, n)) continue;
      const role = D.getAttribute(n, "role");
      if (role === "article" || role === "document") return n;
      if (scroller === 0 && getNativeHost().scrollTarget(n) === n) scroller = n;
    }
    return scroller || I.inputState().root;
  }

  /** After layout: put the handles and the bar where the selection is. True: they changed, lay out again. */
  update(): boolean {
    if (I.inputState().keyboard) {
      this.active = false;
      this.menu = false;
    }
    const field = this.active ? this.activeField() : 0;
    if (field !== 0) return this.updateField(field);
    this.menu = false;
    const s = S.getSelection(), start = this.active && !s.isCollapsed ? this.caret("start") : undefined, end = start && this.caret("end");
    if (start === undefined || end === undefined || I.isBlocked(s.anchorNode) || !shown(s.anchorNode)) {
      this.place = "";
      this.still = true;
      if (this.hold !== undefined && !(D.isValid(s.anchorNode) && D.isValid(s.focusNode))) this.hold = undefined;
      return this.overlay?.hide() ?? false;
    }
    const key = [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset].join();
    if (key !== this.scope) {
      this.scope = key;
      this.whole = S.covers(this.container());
      this.place = "";
    }
    this.watchScroll(start, end);
    const first = clipOf(s.anchorNode), last = clipOf(s.focusNode), forward = S.forward();
    const top = forward ? first : last, bottom = forward ? last : first;
    const from = Math.max(start.y, top.top), to = Math.min(end.y + end.height, bottom.bottom), column = D.parentOf(s.focusNode);
    const middle = start.y === end.y ? (start.x + end.x) / 2 : O.screenPos(column, 0) + D.nodeW(column) / 2;
    const bar = this.still && to > from && (this.hold === undefined || isBarPart(this.hold.part));
    return (this.overlay ??= new SelectionOverlay()).show({
      theme: D.parentOf(s.anchorNode), start: see(start, top), end: see(end, bottom),
      bar: bar ? { x: middle, top: from, bottom: to, all: !this.whole } : undefined,
    });
  }

  private updateField(field: number): boolean {
    const st = I.textField(field)?.touch?.state();
    if (st === undefined || I.isBlocked(field) || !shown(field) || st.key === this.dismissed) {
      this.place = "";
      this.still = true;
      if (this.hold !== undefined && !D.isValid(field)) this.hold = undefined;
      return this.overlay?.hide() ?? false;
    }
    if (st.collapsed && (!this.menu || st.key !== this.menuKey)) {
      this.menu = false;
      this.place = "";
      this.still = true;
      return this.overlay?.hide() ?? false;
    }
    if (st.key !== this.scope) {
      this.scope = st.key;
      this.place = "";
    }
    this.watchScroll(st.start, st.end);
    const clipNode = (n: number): Bounds => {
      const b = clipOf(n);
      if (D.kindOf(field) !== 7) return b;
      const fb = boxOf(field);
      return { left: Math.max(b.left, fb.left), top: Math.max(b.top, fb.top), right: Math.min(b.right, fb.right), bottom: Math.min(b.bottom, fb.bottom) };
    };
    const top = clipNode(st.startNode), bottom = clipNode(st.endNode);
    const cut = !st.readOnly && !st.password && !st.collapsed;
    const copy = !st.password && !st.collapsed;
    const paste = !st.readOnly;
    const all = !st.all;
    const from = Math.max(st.start.y, top.top), to = Math.min(st.end.y + st.end.height, bottom.bottom);
    const middle = st.start.y === st.end.y ? (st.start.x + st.end.x) / 2 : O.screenPos(field, 0) + D.nodeW(field) / 2;
    const showBar = (cut || copy || paste || all) && this.still && to > from && (this.hold === undefined || isBarPart(this.hold.part));
    if (st.collapsed && !showBar && this.still && this.hold === undefined) {
      return this.overlay?.hide() ?? false;
    }
    return (this.overlay ??= new SelectionOverlay()).show({
      theme: field,
      start: st.collapsed ? undefined : see(st.start, top),
      end: st.collapsed ? undefined : see(st.end, bottom),
      bar: showBar ? { x: middle, top: from, bottom: to, cut, copy, paste, all } : undefined,
    });
  }

  private watchScroll(start: Caret, end: Caret): void {
    const place = Math.round(start.x) + "," + Math.round(start.y) + "," + Math.round(end.x) + "," + Math.round(end.y);
    if (place === this.place) return;
    const first = this.place === ""; // the selection changed, not its place
    this.place = place;
    if (first) {
      this.still = true;
      return;
    }
    this.still = false;
    clearTimeout(this.settle);
    this.settle = setTimeout(() => {
      this.still = true;
      if (!this.session.disposed) this.session.requestFrame();
    }, SETTLE_MS) as unknown as number;
  }
}

/** The word at a point; undefined when the point is not on it (beside a short line) or there is only space. */
function wordAt(head: number, x: number, y: number): Word | undefined {
  const host = getNativeHost(), at = S.offsetAt(head, x, y), text = host.textParagraph(head), parent = D.parentOf(head);
  for (const pos of [at, at - 1]) {
    if (pos < 0) continue;
    const [start = pos, end = pos] = host.textWordAt(head, pos);
    if (text.substring(start, end).trim() === "") continue;
    const origin = O.screenOrigin(parent), px = x - origin[0]!, py = y - origin[1]!, rects = host.textSelectionRects(head, start, end);
    for (let i = 0; i + 3 < rects.length; i += 4) {
      const [l, t, w, h] = [rects[i]!, rects[i + 1]!, rects[i + 2]!, rects[i + 3]!];
      if (px >= l - REACH && px <= l + w + REACH && py >= t - REACH && py <= t + h + REACH) return { node: head, start, end };
    }
  }
  return undefined;
}

function nextScroller(n: number): number { return n !== 0 && D.isValid(n) ? getNativeHost().scrollTarget(n) : 0; }
function boxOf(n: number): Bounds {
  const origin = O.screenOrigin(n), left = origin[0]!, top = origin[1]!;
  return { left, top, right: left + D.nodeW(n), bottom: top + D.nodeH(n) };
}
/** The part of the window `node` can be seen in: its scroll containers' boxes. */
function clipOf(node: number): Bounds {
  const window = I.inputState();
  let left = 0, top = 0, right = window.width, bottom = window.height;
  for (let n = nextScroller(node); n !== 0; n = nextScroller(D.parentOf(n))) {
    const b = boxOf(n);
    left = Math.max(left, b.left); top = Math.max(top, b.top); right = Math.min(right, b.right); bottom = Math.min(bottom, b.bottom);
  }
  return { left, top, right, bottom };
}
function see(c: Caret, clip: Bounds): Caret | undefined {
  const y = c.y + c.height;
  return y > clip.top + 1 && y <= clip.bottom + 1 && c.x >= clip.left - 1 && c.x <= clip.right + 1 ? c : undefined;
}
function shown(node: number): boolean {
  for (let n = node; n !== 0 && D.isValid(n); n = D.parentOf(n)) if (D.kindOf(n) !== 4 && D.styleField(n, 1) === 2) return false;
  return true;
}
