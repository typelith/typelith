// The driver of a native test: synthetic input, frame stepping and diagnostics over a running app (app.ts). Only
// `#native-test` (@lapisui/core/testing) and host/testing/probe.ts import this module; a product build never loads it.
import { holding } from '../../runtime/callbacks.js';
import { EditKind as K } from "../protocol/ui-commit.gen.js";
import { getNativeHost, getNativeSession } from "./native.js";
import { NativeElement, type NativeHost } from "./adapter.js";
import { accessibility } from "./native-a11y.js";
import { presented } from "../protocol/presented.js";
import { ensureLive, frameOf, hitTest, hostTurn, moveTo, onEvent, pointerDownAt, pointerUpAt, wheelAt, type AppState, type UiApp } from "./app.js";
import { mountSurface } from "../../native.js";
import * as D from "./session.js";
import * as I from "../input/input.js";
import * as S from "../input/selection.js";
import type { App } from "../../runtime/runtime.js";
import type { Child } from "../../types.js";
import type { Element } from "../../dom/dom-types.js";
import type { ImeDriver, NativeTestApp, NativeTestOptions } from "../../window/surface.js";

/** One command of a transaction: op is the operation name, v the fields after the id, in the order of the Rust wire record. */
export interface TxRecord {
  readonly op: string;
  readonly id: number;
  readonly v: number[];
}

/** NativeTestApp with the probes of `@lapisui/core/native-test`. Nodes are native handles, coordinates are window coordinates. */
export interface NativeProbe extends NativeTestApp {
  /** Wall time blocked on the compositor in the last synchronous frame. */
  readonly stepMs: number;
  readonly stopped: boolean;
  /** Elapsed time (ms). */
  readonly time: number;
  /** Reported by the compositor: last presented frame number, and counts of finished animations and exits (event queue). */
  readonly presentedFrame: number;
  readonly animationEnds: number;
  readonly exitsDone: number;
  /** Mouse cursor of the window (see UiApp.cursor). */
  readonly cursor: string;
  /** Prints each frame's transaction to stdout (one line per command after "tx <frame>"). */
  traceTransactions(on: boolean): void;
  /** Records each frame's transaction for lastTransaction() (for test assertions). */
  recordTransactions(on: boolean): void;
  /** Commands committed in the last frame (with recordTransactions / traceTransactions on). */
  lastTransaction(): TxRecord[];
  /** Group id of a node (one group per node). */
  groupOf(node: number): number;
  /** Deepest node under (x, y): logical layout plus presented scroll positions. */
  hitNode(x: number, y: number): number;
  /** Presented scroll position of a scroll container. */
  scrollX(node: number): number;
  scrollY(node: number): number;
  /** Text width under the current text backend (same measurement as layout: platform fonts for the platform renderer, embedded fonts for reference; weight >= 600 is synthetic bold). */
  textWidth(text: string, size?: number, weight?: number): number;
  /** Runs the event loop for ms milliseconds (one turn if ms <= 0). Returns 0: the event loop reports no completion count. */
  waitIoAsync(ms: number): Promise<number>;
  /** Touch phases 1 Down, 2 Move, 3 Up, 4 Cancel. Events arrive in compositor order on the next frame.
   *  Only the primary contact (id 0 here) activates a click. */
  touch(phase: number, x: number, y: number, id?: number): void;
  /** Presses and releases the secondary button at (x, y) (ContextMenu follows the press). */
  contextMenu(x: number, y: number): void;
  /** Clicks twice at (x, y) (the second Click is followed by DblClick). */
  dblClick(x: number, y: number): void;
  /** One key event (down: keydown, else keyup): dispatched to the focused node (else the top element of the UI), bubbles, then runs the default action (Tab moves focus, Enter / Space
   *  click the focused button, ContextMenu key). mods are Modifier bits (held modifiers are added: after keyDown("Shift") every event has shiftKey). */
  key(down: boolean, key: string, mods?: number): void;
  /** Tab (shift: Shift+Tab): moves focus to the next / previous in tab order, with focus-visible. */
  tab(shift?: boolean): void;
  /** Mouse selection of static text (turned on and off per run; off by default on native unless `select-*` styles enable it). */
  textSelection(on: boolean): void;
  /** Queues a compositor event (kinds: EVENT_* in presented.ts), handled like a real one on the next event pass. Windowless tests use it to feed
   *  events only a real window sends, such as DeviceScale (a = new scale). */
  injectEvent(kind: number, a: number, b: number, id?: number, seq?: number, frame?: number, detail?: readonly number[]): void;
  stop(): void;
}

/** One injectEvent record: a UiEvents row without a compositor (with its frame word and pointer sample). */
interface Injected { kind: number; id: number; a: number; b: number; seq: number; frame: number; detail: Float64Array | null }

/** Headless main pointer and touches: each press gets a new serial (in a window the compositor assigns it), goes to the compositor first, then is dispatched and checked on the UI thread. */
class HeadlessPointer {
  private presses = 0;
  private held = false; // physical drag survives cancellation of the UI press
  private readonly touches = new Map<number, number>();
  constructor(private readonly app: UiApp, private readonly st: AppState) {}
  private press(): number { return this.presses = (this.presses + 1) % 4294967296; }
  private sample(phase: number, x: number, y: number): void {
    getNativeHost().scenePointer(phase, x, y, 0, this.st.mousePress, this.app.time);
  }
  move(x: number, y: number): void {
    if (this.held) this.sample(2, x, y);
    moveTo(this.app, this.st, x, y);
  }
  down(x: number, y: number, button: number): void {
    if (button !== 0) { pointerDownAt(this.app, this.st, x, y, button); return; }
    this.held = true;
    const press = this.st.mousePress = this.press();
    this.sample(1, x, y);
    pointerDownAt(this.app, this.st, x, y, 0, press);
  }
  up(x: number | undefined, y: number | undefined, button: number): void {
    if (button === 0) {
      this.held = false;
      this.sample(3, x ?? this.st.px, y ?? this.st.py);
    }
    pointerUpAt(this.app, this.st, x, y, button);
  }
  click(x: number, y: number): void {
    this.down(x, y, 0);
    this.up(undefined, undefined, 0);
  }
  touch(phase: number, x: number, y: number, id: number): void {
    if (phase === 1) this.touches.set(id, this.press());
    const press = this.touches.get(id);
    if (press === undefined) return;
    getNativeHost().scenePointer(phase | 256, x, y, id, press, this.app.time);
    if (phase === 3 || phase === 4) this.touches.delete(id);
  }
}

function imeOn(op: number, text: string, a: number, b: number, c: number, d: number): void {
  const f = I.activeElement();
  const field = f !== 0 ? I.textField(f) : undefined;
  if (field === undefined) throw new Error("lapis: ime: no focused text field");
  field.ime(op, text, a, b, c, d);
}

function imeDriver(): ImeDriver {
  const d: ImeDriver = {
    compose: (text: string, selStart: number = text.length, selEnd: number = selStart, replStart: number = -1, replEnd: number = -1): ImeDriver => {
      imeOn(0, text, selStart, selEnd, replStart, replEnd);
      return d;
    },
    commit: (text: string, replStart: number = -1, replEnd: number = -1): ImeDriver => { imeOn(1, text, 0, 0, replStart, replEnd); return d; },
    unmark: (): ImeDriver => { imeOn(2, "", 0, 0, -1, -1); return d; },
    cancel: (): ImeDriver => { imeOn(3, "", 0, 0, -1, -1); return d; },
    command: (selector: string): ImeDriver => { imeOn(4, selector, 0, 0, -1, -1); return d; },
    latency: (toTs: number, toPlatform: number): void => { getNativeSession().segments.edit(K.Latency, 0, 0, 0, toTs, toPlatform); },
    busy: (): boolean => !!getNativeSession().segments.edit(K.Busy).values[0],
    clipboard: (): string => getNativeHost().clipboardReadText(),
    setClipboard: (text: string): void => { getNativeSession().segments.edit(K.Clipboard, 0, 0, 0, 0, 0, 0, 0, "", text); },
  };
  return d;
}

/** Mount `fn` headless and return its driver. `format` prints the records of traceTransactions (host/testing/trace.ts; only probe.ts links it). */
export function renderNativeTest(fn: () => Child, options: NativeTestOptions = {}, format?: (r: TxRecord) => string): NativeProbe {
  let root: App | undefined;
  let host: NativeHost | undefined;
  const ui = mountSurface(fn, options, options.mode !== "vsync", options.checksum === true, (app, adapter) => {
    root = app;
    host = adapter;
  });
  const st = ui.state, pointer = new HeadlessPointer(ui, st);
  let keep = false, tracing = false, last: TxRecord[] = [], injected: Injected[] = [];
  st.probe = {
    stepMs: 0,
    events: (scrolled: number[]): void => {
      const rows = injected;
      injected = [];
      for (const r of rows) onEvent(ui, st, scrolled, r.kind, r.id, r.seq, r.a, r.b, r.frame, r.detail);
    },
    scene: (): void => {
      if (!keep) return;
      last = JSON.parse(getNativeHost().formatTx(), (_key, value) => value === null ? NaN : value) as TxRecord[];
      if (!tracing || last.length === 0 || format === undefined) return;
      console.log("tx " + (ui.frames + 1));
      for (const r of last) console.log("  " + format(r));
    },
  };
  function dispose(): void {
    host = undefined;
    ui.stop();
  }
  function nodeOf(element: Element): number {
    if (!(element instanceof NativeElement) || element.host !== host || !D.isValid(element.node)) {
      throw new TypeError("Expected a live element of this surface");
    }
    return element.node;
  }
  function groupOf(node: number): number { return D.isValid(node) ? node : 0; }
  function key(down: boolean, name: string, mods: number = 0): void { holding(() => sendKey(down, name, mods)); }
  function sendKey(down: boolean, name: string, mods: number): void {
    const f = I.activeElement();
    if (!down || f === 0 || I.textField(f)?.composing?.() !== true) return I.keyEvent(ui.root, down, name, mods);
    // As on a device: the input method sees the key first, listeners get it marked, and what it hands back runs only its default.
    I.keyEvent(ui.root, true, name, mods, I.KEY_PLATFORM | I.KEY_COMPOSING);
    I.keyEvent(ui.root, true, name, mods, I.KEY_DEFAULT_ONLY);
  }
  function press(name: string, mods: number = 0): void {
    key(true, name, mods);
    key(false, name, mods);
  }
  function frame(dtMs: number = 16): void { holding(() => frameOf(ui, st, dtMs)); }
  return {
    root: ui.root,
    get stopped() { return ui.stopped; },
    get frames() { return ui.frames; },
    get stepMs() { return st.probe!.stepMs; },
    get time() { return ui.time; },
    get presentedFrame() { return ui.presentedFrame; },
    get animationEnds() { return ui.animationEnds; },
    get exitsDone() { return ui.exitsDone; },
    get cursor() { return ui.cursor; },
    traceTransactions: on => {
      tracing = on;
      if (on) keep = true;
    },
    recordTransactions: on => { keep = on; },
    lastTransaction: () => last,
    groupOf,
    frame,
    frameAsync: dt => ui.frameAsync(dt),
    advance: ms => { for (let left = ms; left > 0; left -= 16) frame(Math.min(left, 16)); },
    waitIoAsync: ms => hostTurn(ms > 0 ? ms : 0).then((): number => 0),
    setViewport: (width, height) => {
      st.vw = width;
      st.vh = height;
      D.setViewport(width);
      I.setWindowMetrics(width, height, I.inputState().scale);
    },
    enableAccessibility: () => accessibility().enable(),
    platformTree: geometry => accessibility().platformTree(geometry),
    perform: (element, action, data) => holding(() => accessibility().perform(nodeOf(element), action, data)),
    bounds: element => { nodeOf(element); return element.getBoundingClientRect(); },
    presented: element => presented(groupOf(nodeOf(element))),
    hitNode: (x, y) => hitTest(ui, x, y),
    hitTest: (x, y) => {
      if (!host) throw new Error("lapis: the app is stopped");
      const n = hitTest(ui, x, y);
      return n === 0 ? null : host.element(n);
    },
    hits: (element, x, y) => {
      const target = nodeOf(element);
      for (let n = hitTest(ui, x, y); n !== 0 && D.isValid(n); n = D.parentOf(n)) if (n === target) return true;
      return false;
    },
    move: (x, y) => holding(() => pointer.move(x, y)),
    pointerDown: (x, y, button) => holding(() => pointer.down(x, y, button ?? 0)),
    pointerUp: (x, y, button) => holding(() => pointer.up(x, y, button ?? 0)),
    click: (x, y) => holding(() => pointer.click(x, y)),
    dblClick: (x, y) => {
      pointer.click(x, y);
      pointer.click(x, y);
    },
    contextMenu: (x, y) => holding(() => {
      pointerDownAt(ui, st, x, y, 2);
      pointerUpAt(ui, st, undefined, undefined, 2);
    }),
    touch: (phase, x, y, id) => holding(() => pointer.touch(phase, x, y, id ?? 0)),
    wheel: (dx, dy, phase) => holding(() => wheelAt(ui, st, dx, dy, phase ?? 0, 0, (phase ?? 0) !== 0, true)),
    scrollX: node => getNativeHost().scrollPos(node, 0),
    scrollY: node => getNativeHost().scrollPos(node, 1),
    key,
    press,
    tab: shift => press("Tab", shift === true ? 1 : 0),
    // A surrogate pair must cross the native key boundary together.
    type: text => { for (const char of text) press(char); },
    ime: imeDriver(),
    textSelection: on => S.setTextSelection(on),
    textWidth: (text, size, weight) => getNativeHost().textWidth(text, size ?? 16, weight ?? 400),
    injectEvent: (kind, a, b, id, seq, row, detail) => {
      injected.push({ kind, id: id ?? 0, a, b, seq: seq ?? 0, frame: row ?? 0, detail: detail === undefined ? null : Float64Array.from(detail) });
    },
    capture: path => ui.capture(path),
    checksum: () => { ensureLive(st); return getNativeHost().checksum(); },
    refresh: () => root!.refresh(),
    stop: dispose, dispose, [Symbol.dispose]: dispose,
    [Symbol.asyncDispose]: async () => { dispose(); await root![Symbol.asyncDispose](); },
  };
}
