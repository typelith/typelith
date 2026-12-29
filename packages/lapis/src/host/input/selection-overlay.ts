// What a finger needs around a selection of static text (touch-selection.ts): a handle at each end and the bar with
// Copy / Select all. The nodes sit last in the window's upper layer, outside the program's tree: they are placed after each
// layout, take no part in the program's events and are pressed through hit().
import { getNativeHost, getNativeSession } from "../native/native.js";
import * as D from "../native/session.js";
import * as I from "./input.js";
import { NodeStyle } from "../../styling/native-style.js";
import { semanticColors } from "../../styling/palette.js";

export type Action = "cut" | "copy" | "paste" | "all";
export type Part = "start" | "end" | "bar" | Action;
export function isBarPart(part: Part | undefined): boolean {
  return part === "bar" || part === "cut" || part === "copy" || part === "paste" || part === "all";
}
/** One end of the selection in window coordinates: the text line's edge. */
export interface Caret { readonly x: number; readonly y: number; readonly height: number }
export interface Bounds { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
export interface BarPlace {
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
  readonly cut?: boolean;
  readonly copy?: boolean;
  readonly paste?: boolean;
  readonly all: boolean;
}
export interface OverlayState {
  /** The element whose colours the overlay takes. */
  readonly theme: number;
  /** undefined: that end is scrolled out of view. */
  readonly start: Caret | undefined;
  readonly end: Caret | undefined;
  /** undefined: hidden while a finger moves or the text scrolls. */
  readonly bar: BarPlace | undefined;
}

const KNOB = 22, TARGET = 48, BAR = 48, GAP = 8;
const NOWHERE: Bounds = { left: 0, top: 0, right: 0, bottom: 0 };
const ACTIONS: readonly Action[] = ["cut", "copy", "paste", "all"];

function labels(): readonly [string, string, string, string] {
  const language = getNativeHost().systemLanguage().toLowerCase();
  if (!language.startsWith("zh")) return ["Cut", "Copy", "Paste", "Select all"];
  return language.includes("hant") || /^zh-(tw|hk|mo)/.test(language)
    ? ["剪下", "複製", "貼上", "全選"]
    : ["剪切", "复制", "粘贴", "全选"];
}

class Knob {
  readonly box: number;
  private readonly dot: number;
  at = NOWHERE;
  /** The dot's centre: two targets of a short word overlap, the nearer dot wins. */
  x = 0;
  y = 0;
  constructor(private readonly overlay: SelectionOverlay, private readonly end: boolean) {
    this.box = overlay.view({ position: "absolute", width: TARGET, height: TARGET, display: "none" });
    this.dot = overlay.view({ position: "absolute", left: (TARGET - KNOB) / 2, top: 0, width: KNOB, height: KNOB });
    D.insert(this.box, this.dot, 0);
  }
  place(caret: Caret | undefined, color: number, width: number): void {
    const { overlay } = this;
    if (caret === undefined) {
      this.at = NOWHERE;
      overlay.style(this.box, { display: "none" });
      return;
    }
    // The dot hangs below the line, outside the selection, with its square corner on the caret; at the window's edge it turns inside.
    const right = this.end ? caret.x + KNOB <= width : caret.x < KNOB;
    const left = right ? caret.x : caret.x - KNOB, top = caret.y + caret.height;
    this.x = left + KNOB / 2;
    this.y = top + KNOB / 2;
    const x = this.x - TARGET / 2;
    this.at = { left: x, top, right: x + TARGET, bottom: top + TARGET };
    overlay.style(this.box, { display: "flex", left: x, top });
    overlay.style(this.dot, {
      backgroundColor: color, borderTopLeftRadius: right ? 0 : KNOB / 2, borderTopRightRadius: right ? KNOB / 2 : 0,
      borderBottomLeftRadius: KNOB / 2, borderBottomRightRadius: KNOB / 2,
    });
  }
}

function inside(b: Bounds, x: number, y: number): boolean { return x >= b.left && x < b.right && y >= b.top && y < b.bottom; }

export class SelectionOverlay {
  private readonly styles = new Map<number, NodeStyle>();
  private readonly root = this.view({ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, userSelect: "none" });
  private readonly start = new Knob(this, false);
  private readonly end = new Knob(this, true);
  private readonly bar = this.view({
    position: "absolute", display: "none", flexDirection: "row", alignItems: "center", minHeight: BAR, borderRadius: 10, borderWidth: 1,
    shadowColor: 0x00000033, shadowOffsetX: 0, shadowOffsetY: 4, shadowBlur: 12, shadowSpread: -2, transitionProperty: "opacity, transform",
  });
  private readonly items: readonly { readonly action: Action; readonly node: number; readonly text: number; readonly line: number | undefined }[];
  private captions = labels();
  private signature = "";
  private at = NOWHERE;
  /** The bar: 0 gone, 1 laid out and still transparent, 2 shown, 3 fading out. */
  private phase = 0;
  private fade = 0;
  private pressed: Part | undefined = undefined;

  constructor() {
    getNativeHost().setHitMode(this.root, 1);
    this.items = ACTIONS.map((action, i) => {
      const line = i > 0 ? this.view({ width: 1, height: 24, display: "none" }) : undefined;
      const [node, text] = this.button(this.captions[i]!);
      if (line !== undefined) D.insert(this.bar, line, 0);
      D.insert(this.bar, node, 0);
      return { action, node, text, line };
    });
    for (const n of [this.start.box, this.end.box, this.bar]) D.insert(this.root, n, 0);
  }

  view(style: Record<string, unknown>): number {
    const node = D.createElement(D.VIEW);
    this.style(node, style);
    return node;
  }
  style(node: number, style: Record<string, unknown>): void {
    let known = this.styles.get(node);
    if (known === undefined) this.styles.set(node, known = new NodeStyle());
    for (const name of Object.keys(style)) known.set(node, name, style[name]);
  }
  private button(label: string): readonly [number, number] {
    const node = this.view({ minHeight: BAR - 2, paddingLeft: 16, paddingRight: 16, display: "flex", alignItems: "center", borderRadius: 9 });
    const text = D.createElement(2);
    this.style(text, { fontSize: "1rem", lineHeight: "1.5rem", fontWeight: 600, whiteSpace: "nowrap" });
    D.setAttribute(node, "role", "button");
    D.insert(text, D.createText(label), 0);
    D.insert(node, text, 0);
    return [node, text];
  }

  /** The part under a finger. */
  hit(x: number, y: number): Part | undefined {
    if ((this.phase === 1 || this.phase === 2) && inside(this.at, x, y)) {
      const visible = this.items.filter(item => D.styleField(item.node, 1) !== 2);
      for (let i = 0; i < visible.length; i++) {
        const right = i + 1 < visible.length ? this.at.left + D.nodeX(visible[i + 1]!.node) : this.at.right;
        if (x < right) return visible[i]!.action;
      }
      return "bar";
    }
    const start = inside(this.start.at, x, y), end = inside(this.end.at, x, y);
    if (start && end) return Math.hypot(x - this.start.x, y - this.start.y) <= Math.hypot(x - this.end.x, y - this.end.y) ? "start" : "end";
    return start ? "start" : end ? "end" : undefined;
  }
  press(part: Part | undefined): void { this.pressed = part; }
  /** While a handle moves the text under it is what a hit test must find. */
  through(on: boolean): void {
    for (const n of [this.start.box, this.end.box, this.bar]) getNativeHost().setHitMode(n, on ? 2 : 0);
  }

  /** Follow the selection. Returns whether anything changed (the window is then laid out again). */
  show(state: OverlayState): boolean {
    const captions = labels();
    for (let i = 0; i < captions.length; i++)
      if (captions[i] !== this.captions[i]) D.setText(D.firstChildOf(this.items[i]!.text), captions[i]!);
    this.captions = captions;
    const { start, end, bar } = state, input = I.inputState(), dark = D.isDarkMode();
    const width = D.nodeW(this.bar), height = D.nodeH(this.bar);
    const hasActions = bar !== undefined && (bar.cut === true || bar.copy !== false || bar.paste === true || bar.all);
    const signature = [state.theme, start?.x, start?.y, start?.height, end?.x, end?.y, end?.height, bar?.x, bar?.top, bar?.bottom,
      bar?.cut, bar?.copy, bar?.paste, bar?.all, captions.join(), dark, this.pressed, this.phase, width, height, input.width, input.height].join();
    if (signature === this.signature) return false;
    if (this.signature === "") D.insert(I.upperLayer(), this.root, 0);
    this.signature = signature;
    const color = (token: keyof typeof semanticColors): number => {
      const slot = Object.keys(semanticColors).indexOf(token), value = getNativeHost().themeColor(state.theme, slot, dark);
      return value !== 0 ? value : parseInt(semanticColors[token][dark ? "dark" : "light"].slice(1) + "ff", 16);
    };
    const ring = color("ring");
    this.start.place(start, ring, input.width);
    this.end.place(end, ring, input.width);
    if (!hasActions || bar === undefined) this.hideBar();
    else {
      const safe = input.environment, reduced = safe?.reducedMotion === true;
      const top = (safe?.safeArea.top ?? 0) + GAP, bottom = input.height - Math.max(safe?.safeArea.bottom ?? 0, safe?.keyboard.height ?? 0) - GAP;
      let y = bar.top - GAP - height;
      if (y < top) y = bar.bottom + KNOB + GAP;
      if (y + height > bottom) y = top;
      const x = Math.max(GAP, Math.min(bar.x - width / 2, input.width - GAP - width));
      this.at = { left: x, top: y, right: x + width, bottom: y + height };
      // Its size is known after the first layout: it fades in from where it belongs.
      if (this.phase === 0 || this.phase === 3) {
        clearTimeout(this.fade);
        getNativeHost().setHitMode(this.bar, 0);
        this.phase = 1;
      } else if (this.phase === 1 && width > 0) this.phase = 2;
      const shown = this.phase === 2, border = color("border"), accent = color("accent"), fg = color("popover-fg");
      this.style(this.bar, {
        display: "flex", left: x, top: y, backgroundColor: color("popover"), borderColor: border, opacity: shown ? 1 : 0,
        scale: shown || reduced ? 1 : 0.97, transitionDuration: reduced ? 120 : 180, transitionTimingFunction: reduced ? "ease-out" : "spring-snappy",
      });
      let seen = false;
      for (const item of this.items) {
        const on = item.action === "cut" ? bar.cut === true
          : item.action === "copy" ? bar.copy !== false
          : item.action === "paste" ? bar.paste === true
          : bar.all;
        if (item.line !== undefined) this.style(item.line, { backgroundColor: border, display: on && seen ? "flex" : "none" });
        this.style(item.node, { display: on ? "flex" : "none", backgroundColor: this.pressed === item.action ? accent : 0 });
        this.style(item.text, { color: fg });
        if (on) seen = true;
      }
    }
    return true;
  }

  private hideBar(): void {
    if (this.phase === 0 || this.phase === 3) return;
    const session = getNativeSession();
    this.phase = 3;
    this.at = NOWHERE;
    getNativeHost().setHitMode(this.bar, 2);
    this.style(this.bar, { opacity: 0, scale: 1, transitionDuration: 100, transitionTimingFunction: "ease-out" });
    this.fade = setTimeout(() => {
      if (session.disposed || this.phase !== 3) return;
      this.phase = 0;
      this.style(this.bar, { display: "none" });
      session.requestFrame();
    }, 120) as unknown as number;
  }

  hide(): boolean {
    if (this.signature === "") return false;
    this.signature = "";
    this.pressed = undefined;
    this.start.place(undefined, 0, 0);
    this.end.place(undefined, 0, 0);
    this.hideBar();
    return true;
  }
}
