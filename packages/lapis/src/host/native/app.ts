import { setUncaughtExceptionFallback } from "lith:process";
import { domCodes, namedKeys } from '../input/platform-keys.gen.js';
// Input, reactive updates and layout coordination stay in the host layer. The Rust session produces and commits scene transactions;
// non-step frames notify the current isolate through a persistent Port.
import { getNativeHost, getNativeSession, disposeNativeSession, createNativeWindowSession, withSurface, type NativeWindowSession } from "./native.js";
import { EVENT_FRAME, EVENT_ANIMATION_END, EVENT_SCROLL, EVENT_REMOVED, EVENT_DEVICE_SCALE, EVENT_GESTURE_START, EVENT_GESTURE_END, EVENT_VALUE_CHANGE, EVENT_VALUE_END, EVENT_VALUE_FAULT, EVENT_ANCHOR_SIDE, presented } from "../protocol/presented.js";
import { scope } from "../../signals/index.js";
import { EditKind as K } from "../protocol/ui-commit.gen.js";
import * as D from "./session.js";
import { ListenerMaskBit, newEvent, type NativeEvent } from "../protocol/dispatch.js";
import type { PointerType } from "../../dom/dom-types.js";
import * as I from "../input/input.js";
import * as S from "../input/selection.js";
import { TouchSelection } from "../input/touch-selection.js";
import { deliverResizeObservations } from "../window/resize.js";
import { anchorSideEvent, settleAnchors } from "../window/anchors.js";
import { animationFramesPending, driveAnimationFrames, runAnimationFrames, setFrameTime } from "../window/raf.js";
import { dispatchValueEvent } from "../../motion/values.js";
import { guard } from "../../runtime/callbacks.js";
import { dispatchGestureEvent, nativeGestureNodes } from "../../interaction/drag.js";
import { a11yAction, a11yFrame, INPUT_A11Y_ACTION } from "./native-a11y.js";
import { windowDataOf, type WindowStateKind } from "../../window/window.js";
import { bindWindowDriver, PlatformError, requestWindowClose, type UserAction } from "../../window/owner.js";
import { styleTable } from "../../generated/style-table.js";
import { WindowMetricsReader, type WindowMetrics } from "../../protocol/window-metrics.gen.js";

// A motionValue without an explicit clock lives in the compositor's value table (registered at module init, so values created at user module top level count too).

export interface RunOptions {
  width: number;
  height: number;
  /** Clear color (0xRRGGBBAA), white by default. */
  clearColor?: number;
  /** "step" (default, no window: a frame runs only on frame(), reproducible) or "vsync" (the compositor advances by itself; await frameAsync() for the next frame). */
  mode?: string;
  /** Compute a framebuffer checksum each frame (checksum(); for golden tests). */
  checksum?: boolean;
  /** Cache directory for asset variants derived on demand. Default: `<app>/lith-assets` under the system cache directory (macOS `~/Library/Caches/…`), created on first use. */
  cacheDir?: string;
  /** True when the application draws its own title bar (Wayland pre-first-commit). */
  customTitleBar?: boolean;
}

/** The app returned by run(): the window entry uses it to advance frames, capture and stop; the test driver (host/native/driver.ts) also uses state directly. */
export interface UiApp {
  readonly stopped: boolean;
  /** Root node (a View; run mounts the UI under it). */
  readonly root: number;
  readonly state: AppState;
  /** Number of frames run and elapsed time (ms). */
  frames: number;
  time: number;
  /** Reported by the compositor: last presented frame number, and counts of finished animations and exits (event queue). */
  presentedFrame: number;
  /** Mouse cursor of the window (a CSS cursor keyword): the effective `cursor-*` of the deepest element under the pointer (the capturing node while
   *  captured), inherited as in CSS, else "auto". Recomputed after pointer moves and after each frame's layout; changes go to the platform (NSCursor in a macOS window; only recorded without a window). */
  cursor: string;
  animationEnds: number;
  exitsDone: number;
  /** Lets the event loop deliver ready IO, timers and their microtasks first, then advances one frame. In vsync mode it waits for the compositor's port notification. */
  frameAsync(dtMs?: number): Promise<void>;
  /** Writes the next frame as a PNG (ASCII path). */
  capture(path: string): void;
  /** Unmounts the UI and stops the compositor. */
  stop(): void;
}

/** What the test driver adds to a frame: events fed before the compositor's, and a look at the scene before its commit. */
export interface FrameProbe { events(scrolled: number[]): void; scene(): void; stepMs: number }

/** State of the frame loop and the pointer. */
export interface AppState {
  active: boolean;
  /** Watcher of the project directory in dev mode (lith watch), for hot-reloading images; closed on stop. */
  wait: FrameWait | null;
  /** The `setState` whose change is under way. */
  stateWait: { resolve: () => void; reject: (reason: unknown) => void } | null;
  stepping: boolean;
  cursorKind: number; // cursor currently handed to the platform (index into CURSOR_NAMES)
  px: number;
  py: number;
  probe: FrameProbe | null; // installed only by the test driver
  unmount: (() => void) | null;
  /** Set while the user's request to close waits for the input before it. */
  closing: ReturnType<typeof setTimeout> | undefined;
  /** Barriers read so far: each lets the input behind it come. And how many when `closing` was set. */
  barriersRead: number;
  barriersAtClose: number;
  /** Whether the most recent secondary-button `contextmenu` event was prevented by JS. */
  contextMenuHandled: boolean;
  vw: number; // viewport (layout size)
  vh: number;
  lastClick: number; // target, time and click count of the last Click (detail, DblClick)
  lastClickTime: number;
  clickCount: number;
  downTarget: number; // input, time and click count of the last primary press (double-click selects a word, triple-click a paragraph)
  downX: number;
  downY: number;
  downTime: number;
  downCount: number;
  textDown: number; // parent node of the last press on static text (click count)
  mouse: I.PointerTrack;
  primary: I.PointerTrack;
  mousePress: number;
  trackpad: Trackpad; // system trackpad pinch (merges the zoom and rotate streams into one gesturestart .. gestureend)
  /** Scroll containers whose Scroll event is still to be sent. */
  readonly scrolledAway: Set<number>;
}

/** The OS trackpad pinch being dispatched: which streams run (1 magnify, 2 rotate), the cumulative scale and
 *  clockwise rotation, and the node under the pointer at gesturestart. */
interface Trackpad { active: number; scale: number; rotation: number; canceled: boolean; target: number }
/** The UiEvents kind of a trackpad gesture row (lapis_host::input::IN_GESTURE): frame = kind | phase << 8, a = delta. */
const INPUT_GESTURE = 30;
/** lapis_host::IN_BARRIER: a = token. Keys after it wait until the input before it, and what that did to the focus, is done. */
const INPUT_BARRIER = 29;
/** lapis_host::IN_CLOSE: the user asked the window to close, after all the input before it. */
const INPUT_CLOSE = 31;
/** How long to wait for that input (ms): where no frame comes to read it, or a key is never answered, the window still closes.
 *  Then a shorter time for each part of it that still comes. Only input from before the request adds to the wait, so it ends: at
 *  most CLOSE_PATIENCE, CLOSE_STEP for each barrier in that input, and the time of the frames that run meanwhile. */
const CLOSE_PATIENCE = 1000, CLOSE_STEP = 200;

interface FrameWait {
  after: number;
  /** False while the frame waits for room in the queue to T0 (commit() < 0). */
  sent: boolean;
  resolve: () => void;
  reject: (reason: unknown) => void;
}

export function frameOf(app: UiApp, st: AppState, dtMs: number): void {
  ensureLive(st);
  if (!st.stepping) throw new Error("lapis: vsync requires frameAsync()");
  const sent = frameBegin(app, st);
  ensureLive(st);
  if (!sent) throw new Error("lapis: the compositor did not take the frame before");
  const host = getNativeHost(), start = st.probe ? performance.now() : 0;
  host.step(dtMs);
  if (st.probe) st.probe.stepMs = performance.now() - start;
  frameEnd(app, st, dtMs);
}

export function hostTurn(ms: number): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    setTimeout(resolve, ms);
  });
}

async function frameYielding(app: UiApp, st: AppState, dtMs: number): Promise<void> {
  await hostTurn(0);
  ensureLive(st);
  if (st.stepping) {
    frameOf(app, st, dtMs);
    return;
  }
  if (st.wait !== null) throw new Error("lapis: a frame is already pending");
  const before = getNativeHost().framesDone();
  const sent = frameBegin(app, st);
  ensureLive(st);
  // Without room for it, any frame T0 has ended since may be the one that made room.
  const after = sent ? getNativeHost().framesDone() : before;
  await new Promise<void>((resolve: () => void, reject: (reason: unknown) => void): void => {
    st.wait = { after, sent, resolve, reject };
    getNativeSession().frameWaitArmed = true;
    // asked for by a callback of this frame, before anything listened
    if (animationFramesPending() || getNativeSession().awaitsInput) getNativeSession().requestFrame();
  });
}

/** What `setTitle`, `setWindowState` and `resizeWindow` of the compositor answer: 0 refused, 1 done, 2 not possible here, 3 under way. */
function refusal(answer: number): PlatformError {
  return new PlatformError(answer === 2 ? "NOT_IMPLEMENTED" : "INTERNAL");
}

/** Ends the wait of `setState` for a change that was under way. */
function checkWindowState(st: AppState): void {
  const pending = st.stateWait;
  if (pending === null) return;
  const status = getNativeHost().windowStateStatus();
  if (status === 3) return;
  st.stateWait = null;
  syncSurface(st);
  if (status === 1) pending.resolve();
  else pending.reject(refusal(status));
}

function frameReady(app: UiApp, st: AppState): void {
  if (!st.active) return;
  const host = getNativeHost();
  host.acknowledge();
  if (st.closing === undefined && host.closeRequested()) closeIn(app, st, CLOSE_PATIENCE);
  checkWindowState(st);
  const wait = st.wait;
  if (wait === null || getNativeHost().framesDone() === wait.after) return;
  try {
    if (!wait.sent) {
      resend(wait);
      return;
    }
    st.wait = null;
    getNativeSession().frameWaitArmed = false;
    frameEnd(app, st, 0);
    wait.resolve();
  } catch (e) {
    st.wait = null;
    wait.reject(e);
  }
}

/** T0 has ended a frame since this one found no room: send it, or wait for the next frame T0 ends. */
function resend(wait: FrameWait): void {
  const host = getNativeHost();
  wait.after = host.framesDone();
  try {
    if (host.commit() < 0) return;
  } catch (e) {
    answerBarriers();
    throw e;
  }
  wait.sent = true;
  wait.after = host.framesDone();
  getNativeSession().frameWaitArmed = true;
  answerBarriers();
}

/** Asks the app whether the window may close: 0, once the effects and microtasks of the input before have run; otherwise when no
 *  input that waited its turn has come for `ms`. In a turn of its own, whatever the handlers of that input threw. */
function closeIn(app: UiApp, st: AppState, ms: number): void {
  const session = getNativeSession();
  clearTimeout(st.closing);
  st.barriersAtClose = st.barriersRead;
  st.closing = setTimeout((): void => {
    st.closing = undefined;
    if (st.active && !session.disposed) withSurface(session, (): void => { closeNow(app, st, ms > 0); });
  }, ms);
}

function closeNow(app: UiApp, st: AppState, unread: boolean): void {
  const host = getNativeHost();
  if (!host.closeRequested()) return;
  if (!unread) {
    requestWindowClose(getNativeSession().window, () => host.cancelClose());
    return;
  }
  // The thread may have been busy all the time: what has come is read here. That, and what a long frame read just before this
  // turn, may let more come.
  const before = st.barriersAtClose;
  try {
    poll(app, st);
    I.editFrame(app.time);
  } finally {
    answerBarriers();
    // Unless the request itself was read just now.
    if (st.active && st.closing === undefined) closeIn(app, st, st.barriersRead === before ? 0 : CLOSE_STEP);
  }
}

// The host applies the same snapshot to Taffy before publishing it. SyncSurface reads the WindowMetrics row
// from the compositor's lith::sab mirror page with the generated reader. surfaceMetrics() is the per-frame poll: true
// when it took a new host snapshot and published it on the page. Never interpolate the keyboard on the TS clock.
type MetricsSource = (out: WindowMetrics) => boolean;
const metricsPages = new WeakMap<object, WindowMetricsReader>();
const surfacePage: MetricsSource = out => {
  const host = getNativeHost();
  if (!host.surfaceMetrics()) return false;
  let page = metricsPages.get(host);
  if (page === undefined) {
    page = new WindowMetricsReader(host.windowMetricsBuffer());
    metricsPages.set(host, page);
  }
  return page.read(out);
};
const metricsRow: WindowMetrics = {
  innerWidth: 0, innerHeight: 0, devicePixelRatio: 1, maxFps: 0, safeAreaTop: 0, safeAreaRight: 0, safeAreaBottom: 0, safeAreaLeft: 0,
  keyboardHeight: 0, keyboardDurationMs: 0, keyboardCurve: 0, fontScale: 1, dark: false, highContrast: false, reducedMotion: false,
  active: true, primaryPointer: 0, canHover: true, state: 0, titleBarLeft: 0, titleBarHeight: 0,
};
function syncSurface(st: AppState, source: MetricsSource = surfacePage): void {
  if (st.stepping) return;
  const m = metricsRow;
  if (!source(m)) return;
  const input = I.inputState();
  st.vw = m.innerWidth;
  st.vh = m.innerHeight;
  const previous = input.environment;
  if (previous?.innerWidth !== st.vw) D.setViewport(st.vw);
  if (previous?.devicePixelRatio !== m.devicePixelRatio) D.setScreenScale(m.devicePixelRatio);
  const userScheme = getNativeSession().userScheme;
  D.setDarkMode(userScheme === 'system' ? m.dark : userScheme === 'dark');
  if (previous?.fontScale !== m.fontScale) D.setFontScale(m.fontScale);
  if (previous?.reducedMotion !== m.reducedMotion) D.setReducedMotion(m.reducedMotion);
  // window-inactive: variants: WindowData.active
  if (previous?.active !== m.active) {
    D.setWindowActive(m.active);
    if (!m.active) I.clearHeldKeys();
  }
  input.environment = windowDataOf(m);
  I.setWindowMetrics(st.vw, st.vh, m.devicePixelRatio);
}

// Consume input, then process images, rAF, layout and the scene, and publish commands last.
function settleLayout(first: boolean): boolean {
  const resized = deliverResizeObservations();
  return settleAnchors(first) || resized;
}

/** Lets the held keys go once the document is laid out, and the handlers' microtasks have run too: an app focuses a new
 *  field after it is mounted. Runs however the frame ended: a handler that throws must not leave the keyboard dead. */
function answerBarriers(session: NativeWindowSession = getNativeSession()): void {
  if (session.disposed) return;
  const token = session.barriers.at(-1);
  if (token === undefined) return;
  session.barriers.length = 0;
  setTimeout((): void => {
    if (!session.disposed) withSurface(session, (): void => { session.segments.edit(K.Reply, token, 2); });
  }, 0);
}

/** False when the frame waits for room in the queue. What was typed is not on its way to the screen then, so the keys held for it
 *  stay held until the frame is sent. */
function frameBegin(app: UiApp, st: AppState): boolean {
  const session = getNativeSession();
  session.inputAsked();
  let sent = true;
  try {
    sent = beginFrame(app, st, session);
  } finally {
    if (sent && !session.disposed) answerBarriers(session);
  }
  return sent;
}

function beginFrame(app: UiApp, st: AppState, session: NativeWindowSession): boolean {
  const live = (): boolean => st.active && !session.disposed && getNativeSession() === session;
  syncSurface(st);
  checkWindowState(st);
  poll(app, st);
  if (!live()) return false;
  // Edit session: the virtual platform advances one frame and delivers due delta batches.
  I.editFrame(app.time);
  if (!live()) return false;
  setFrameTime(app.time);
  // <img> whose src changed: load, decode, dispatch load / error (installed only if the program has an <img>, image.ts).
  const images = session.processImages;
  if (images !== undefined) {
    (images as () => void)();
    if (!live()) return false;
  }
  // requestAnimationFrame callbacks (lapis's own, raf.ts): before layout, with this frame's time; signals they write take effect in this frame.
  if (animationFramesPending()) {
    runAnimationFrames(app.time, live);
    if (!live()) return false;
  }
  I.prepareEdits();
  D.layout(app.root, st.vw, st.vh);
  // Resize observers, overlay direction and fit limits: report changes after layout; relayout if a callback changed something (at most 4 passes, the rest next frame).
  for (let pass = 0; pass < 4; pass++) {
    const changed = settleLayout(pass === 0);
    if (!live()) return false;
    if (!changed) break;
    D.layout(app.root, st.vw, st.vh);
  }
  const { touch } = S.selection();
  for (let pass = 0; pass < 3 && touch?.update(); pass++) {
    if (!live()) return false;
    D.layout(app.root, st.vw, st.vh);
  }
  S.decorateTextSelection();
  // The cursor under the pointer follows style changes (hover: variants, class toggles).
  updateCursor(app, st);
  // Accessibility: when a screen reader is on, send changed semantic records to Rust, which adds geometry for the platform adapter (after layout, before the scene).
  a11yFrame(app.time);
  getNativeHost().generateScene();
  st.probe?.scene();
  if (!live()) return false;
  return getNativeHost().commit() >= 0;
}

// After the compositor painted this frame: frame count, time and this frame's events.
function frameEnd(app: UiApp, st: AppState, dtMs: number): void {
  app.frames++;
  if (st.stepping) {
    app.time += dtMs;
    I.inputState().time = app.time;
  }
  try {
    poll(app, st);
  } catch (e) {
    answerBarriers();
    throw e;
  }
  if (st.active) getNativeSession().inputRead();
  // What the input changed is laid out by the next frame, which answers: a key that moves by lines needs the lines.
}

function poll(app: UiApp, st: AppState): void {
  const scrolled: number[] = [];
  st.probe?.events(scrolled);
  const session = getNativeSession(), e = session.eventRing;
  let hasPending = false, pk = 0, pid = 0, pseq = 0, pa = 0, pb = 0, pframe = 0;
  let curPx = st.px, curPy = st.py;
  while (st.active) {
    // the event ring: the batch drained in one call, records read by index
    const k = session.nextEvent();
    if (k === 0) break;
    const at = session.eventAt;
    const id = e[at + 1]!, frame = e[at + 2]!, seq = e[at + 3]!, a = e[at + 4]!, b = e[at + 5]!;
    if (hasPending) {
      // platform/mod.rs emits (16, 0, 0, seq, w.x, w.y) before every (19, target, frame, seq, dx, dy).
      // When cursor coordinates (w.x, w.y) have not changed while a wheel event is pending, skip the
      // redundant stationary move so back-to-back trackpad/momentum wheel samples coalesce per frame.
      if (pk === 19 && k === 16 && (seq & 65536) === 0 && id === 0 && a === curPx && b === curPy) {
        continue;
      }
      // of one phase: neither the begin nor the end of a stream goes under in its updates
      if (pk === 19 && k === 19 && pid === id && pseq === seq && pframe === frame) {
        pa += a;
        pb += b;
        continue;
      }
      if (pk === 16 && k === 16 && (pseq & 65536) === 0 && pid === id && pseq === seq) {
        pa = a;
        pb = b;
        pframe = frame;
        curPx = a;
        curPy = b;
        continue;
      }
      onEvent(app, st, scrolled, pk, pid, pseq, pa, pb, pframe);
      curPx = st.px;
      curPy = st.py;
      hasPending = false;
    }
    if (k === 19) {
      hasPending = true;
      pk = k; pid = id; pseq = seq; pa = a; pb = b; pframe = frame;
    } else if (k === 16 && (seq & 65536) === 0) {
      hasPending = true;
      pk = k; pid = id; pseq = seq; pa = a; pb = b; pframe = frame;
      curPx = a;
      curPy = b;
    } else {
      onEvent(app, st, scrolled, k, id, seq, a, b, frame, e.subarray(at + 6, at + 12));
      curPx = st.px;
      curPy = st.py;
    }
  }
  if (hasPending && st.active) {
    onEvent(app, st, scrolled, pk, pid, pseq, pa, pb, pframe);
  }
  dispatchScrolls(app, st, scrolled);
}

// One event from the compositor (or injectEvent).
// `detail`: this row's pointer sample [pressure, radius, buttons, modifiers, pointer, device] (carried by contact and gesture rows).
export function onEvent(app: UiApp, st: AppState, scrolled: number[], k: number, id: number, seq: number, a: number, b: number, frame: number, detail: Float64Array | null = null): void {
  // Deliver accepted native edits before a press or key can change the active document.
  if ((k === 17 || k === 20 || k === 21) && getNativeSession().editHosts.size) {
    I.editFrame(app.time);
    if (!st.active) return;
  }
  if (k === EVENT_FRAME) {
    app.presentedFrame = frame;
    // In vsync mode the time is the compositor's frame time (a, ms; follows the display refresh, about 8.33 ms per frame at 120 Hz). Step mode accumulates frame(dtMs) and ignores this (reproducible).
    if (!st.stepping && a > app.time) {
      app.time = a;
      I.inputState().time = a;
    }
  } else if (k === 12) {
    getNativeSession().menus.complete(id, a);
  } else if (k === EVENT_ANCHOR_SIDE) {
    anchorSideEvent(id, a);
  } else if (k === 11) {
    // ExitSettled carries the ticket and the same wide node generation as hit events.
    if (D.isValid(id)) getNativeSession().settleExit(id, a);
  } else if (k === EVENT_ANIMATION_END) {
    app.animationEnds++;

  }
  else if (k === EVENT_REMOVED) {
    app.exitsDone++;

  }
  else if (k === EVENT_SCROLL) {
    // Scroll position changed (the UI thread virtualizes long lists from it; hit testing reads the presented state table directly): dispatch Scroll.
    if (scrolled.indexOf(id) < 0) scrolled.push(id);
  } else if (k === EVENT_DEVICE_SCALE && I.inputState().environment === undefined) {
    // The window moved to another screen or its resolution changed: a = new scale. dpx conversion changes, so all styles are recomputed and relaid out; setScreenScale does nothing if the scale is unchanged.
    D.setScreenScale(a);
    const ins = I.inputState();
    I.setWindowMetrics(ins.width, ins.height, a);
  } else if (k === EVENT_VALUE_CHANGE || k === EVENT_VALUE_END || k === EVENT_VALUE_FAULT) {
    // ValueChange / ValueEnd / ValueFault of the value table (the generation was already checked in nextEvent).
    dispatchValueEvent(k, id, a, b);
  } else if (k === EVENT_GESTURE_START || k === EVENT_GESTURE_END) {
    // Start / end of a gesture recognized by the compositor (frame = GestureKind, plus 256 when vetoed or cancelled). TS receives only these two.
    // A drag started: the static-text drag selection caused by the same press ends here (as on the Web, dragging an element selects no text).
    if (k === EVENT_GESTURE_START) S.textSelectionPointer(2, 0, st.px, st.py, 0, 0);
    if (D.isValid(id)) dispatchGestureEvent(id, k, frame, a, b, st.px, st.py, detail === null ? MOUSE : gesturePointer(detail));
  } else if (k === INPUT_BARRIER) {
    if (id === 1) {
      // Reply to macOS rightMouseDown contextmenu query: 1 = JS prevented default, 0 = allow fallback Edit NSMenu.
      const handled = st.contextMenuHandled;
      st.contextMenuHandled = false;
      getNativeSession().segments.edit(K.Reply, a, +handled);
    } else {
      // The document's own commands (Enter, a shortcut) arrive as its edit batch.
      getNativeSession().barriers.push(a);
      st.barriersRead++;
      I.editFrame(app.time);
    }
  } else if (k === INPUT_CLOSE) {
    // One that the app has refused meanwhile asks nothing.
    if (getNativeHost().closeRequested()) closeIn(app, st, 0);
    I.editFrame(app.time);
  } else if (k === INPUT_GESTURE) {
    trackpadGesture(app, st, frame & 0xff, (frame >> 8) & 0xff, a);
  } else if (k === 23 || ((k === 16 || k === 17 || k === 18) && (seq & 65536) !== 0)) {
    contactEvent(app, st, k, id, frame, seq, a, b, detail);
  } else if (k >= 16 && k <= 21) {
    platformInput(app, st, k, id, seq, a, b, frame);
  } else if (k >= 24 && k <= 28) {
    const kind = k === 24 ? 'BackBegin' : k === 25 ? 'BackProgress' : k === 26 ? 'BackCancel' : k === 27 ? 'BackCommit' : 'BackInvoke';
    getNativeSession().back?.dispatch({kind, progress:a, edge:seq === 1 ? 'right' : 'left'});
  } else if (k === INPUT_A11Y_ACTION) {
    // Screen reader action: id = node, seq = action code, a / b = coordinates; routed the same way as the test host's perform().
    a11yAction(id, seq, a, b);
  }
}

// Input of a real window (sent only by the macOS liblithui: lith_input_push in crates/lapis/src/platform/mod.rs):
// 16 move, 17 / 18 down / up (id = button), 19 wheel, 20 / 21 keys (id = code point, or a named key from 0x110000); seq = modifier bits.
// The frame of 17 is the press serial assigned by the compositor (optimistic gesture recognition already started there; a veto names the press with it).
function platformInput(app: UiApp, st: AppState, k: number, id: number, mods: number, a: number, b: number, frame: number): void {
  if (k >= 16 && k <= 18 && selectionPress(k, id, a, b)) return;
  if (k >= 16 && k <= 19) {
    const ins = I.inputState(), prev = ins.mods;
    ins.mods = mods & 0x0f;
    try {
      if (k === 16) moveTo(app, st, a, b);
      else if (k === 17) pointerDownAt(app, st, a, b, id, id === 0 ? frame : 0);
      else if (k === 18) pointerUpAt(app, st, a, b, id);
      else wheelAt(app, st, a, b, frame & 0xff, id, (frame & 0x100) !== 0);
    } finally {
      ins.mods = prev;
    }
  }
  // macos.m puts the text-input flags (I.KEY_*) above the modifier bits; `a` is the reply token of an asked key
  // `b` of a key: 1 + the place of its physical key in `domCodes`, 0 when the host does not know it
  else I.keyEvent(app.root, k === 20, platformKey(id), mods & 0xff, mods & 0x1f00, a, true, b > 0 ? domCodes[b - 1] : undefined);
}

/** The mouse on a handle or the bar a finger left behind; elsewhere its press takes them away. */
function selectionPress(k: number, button: number, x: number, y: number): boolean {
  const { touch } = S.selection();
  if (touch === undefined || !(k === 17 ? button === 0 && touch.down(-1, x, y, false) : touch.owns(-1))) return false;
  if (k === 16) touch.move(-1, x, y);
  else if (k === 18 && button === 0) { touch.move(-1, x, y); touch.end(-1, false); }
  return true;
}

function platformKey(id: number): string {
  if (id < 0x110000) {
    if (id < 0x10000) return String.fromCharCode(id);
    const c = id - 0x10000;
    return String.fromCharCode(0xd800 + Math.floor(c / 1024)) + String.fromCharCode(0xdc00 + (c % 1024));
  }
  return namedKeys[id - 0x110000] ?? "Unidentified";
}

// Containers scrolled in this batch each get one Scroll, in group id order (no bubbling; like the DOM, at most once per frame).
// A container that is out of the window, in a page that another one covers, hears of it when it is back, as it can be measured only then.
function dispatchScrolls(app: UiApp, st: AppState, scrolled: readonly number[]): void {
  if (scrolled.length === 0 && st.scrolledAway.size === 0) return;
  for (const n of scrolled) st.scrolledAway.add(n);
  const ids = Array.from(st.scrolledAway);
  ids.sort((a: number, b: number): number => a - b);
  for (const n of ids) {
    if (D.isValid(n) && !I.isInside(n, app.root)) continue;
    st.scrolledAway.delete(n);
    if (D.isValid(n) && I.hasHandler(n, ListenerMaskBit.Scroll)) I.dispatchEvent(ListenerMaskBit.Scroll, newEvent(ListenerMaskBit.Scroll, n, app.time, 0), false);
  }
}

/** Deepest node under (x, y) (window coordinates): logical layout plus presented scroll positions; fingers (`type`) also get the enlarged touch-target hit area. */
export function hitTest(app: UiApp, x: number, y: number, type: PointerType = "mouse"): number {
  const host = getNativeHost();
  return I.filterHit(type === "touch" ? host.sceneTouchTest(app.root, x, y) : host.sceneHitTest(app.root, x, y));
}

// Pointer events (at the target; clientX / Y are the pointer position, x / y become each station's local coordinates on dispatch).
/** The mouse as a gesture's pointer. */
const MOUSE = { id: 1, type: 'mouse' } as const;
/** The pointer of a GestureStart / End row: its contact id and type; a mouse is pointer 1, as in PointerEvents. */
function gesturePointer(detail: Float64Array): { id: number; type: "mouse" | "touch" | "pen" } {
  const device = detail[5]!;
  return device === 1 ? { id: detail[4]!, type: "touch" } : device === 2 ? { id: detail[4]!, type: "pen" } : MOUSE;
}

/** One trackpad gesture row: the magnify / rotate streams become one gesturestart .. gestureend at the node under the
 *  pointer (WebKit's GestureEvent: cumulative scale, clockwise degrees), the shape gestures.ts reads on every host. */
function trackpadGesture(app: UiApp, st: AppState, kind: number, phase: number, delta: number): void {
  const t = st.trackpad, bit = kind === 1 ? 1 : 2;
  const send = (type: 'gesturestart' | 'gesturechange' | 'gestureend'): void => {
    if (t.target && D.isValid(t.target)) {
      I.emit(t.target, type, { scale: t.scale, rotation: t.rotation, clientX: st.px, clientY: st.py, canceled: t.canceled });
    }
  };
  if (phase === 1) {
    if (t.active === 0) {
      t.scale = 1; t.rotation = 0; t.canceled = false;
      t.target = st.primary.hovered.length > 0 ? st.primary.hovered[0]! : hitTest(app, st.px, st.py);
      send('gesturestart');
    }
    t.active |= bit;
  }
  if ((t.active & bit) === 0) return;
  if (kind === 1) t.scale *= 1 + delta;
  else t.rotation += delta;
  if (phase === 3 || phase === 4) {
    if (phase === 4) t.canceled = true;
    t.active &= ~bit;
    if (t.active === 0) send('gestureend');
  } else if (delta !== 0) send('gesturechange');
}

function pointerEvent(app: UiApp, st: AppState, ev: number, target: number, button: number): NativeEvent {
  return sampleEvent(app, st.primary, ev, target, button, st.px, st.py);
}

function sampleEvent(app: UiApp, p: I.PointerTrack, ev: number, target: number, button: number, x: number, y: number): NativeEvent {
  const e = newEvent(ev, target, app.time, I.inputState().mods);
  e.pointerId = p.id; e.pointerType = p.type; e.isPrimary = p.primary;
  e.pressure = p.pressure || (p.buttons ? 0.5 : 0);
  e.width = e.height = p.size;
  e.clientX = x;
  e.clientY = y;
  e.button = button;
  e.buttons = p.buttons;
  return e;
}

/** The W3C `buttons` bit of `button` (0 primary → 1, 1 auxiliary → 4, 2 secondary → 2, 3 back → 8, 4 forward → 16, n → 1 << n); never 0 (N8). */
export function buttonBit(button: number): number {
  return button === 1 ? 4 : button === 2 ? 2 : 1 << (button & 31);
}

function updateHover(app: UiApp, p: I.PointerTrack, target: number, x: number, y: number): void {
  const chain: number[] = [];
  for (let n = target; n !== 0 && D.isValid(n); n = D.parentOf(n)) if (D.kindOf(n) !== 4) chain.push(n);
  const old = p.hovered;
  p.hovered = chain;
  for (const n of old) if (chain.indexOf(n) < 0 && D.isValid(n)) I.dispatchEvent(ListenerMaskBit.PointerLeave, sampleEvent(app, p, ListenerMaskBit.PointerLeave, n, -1, x, y), true);
  for (let k = chain.length - 1; k >= 0; k--) {
    const n = chain[k]!;
    if (old.indexOf(n) < 0) I.dispatchEvent(ListenerMaskBit.PointerEnter, sampleEvent(app, p, ListenerMaskBit.PointerEnter, n, -1, x, y), true);
  }
}

export function moveTo(app: UiApp, st: AppState, x: number, y: number): void {
  const moved = x !== st.px || y !== st.py;
  st.px = x;
  st.py = y;
  const cap = st.primary.capture;
  if (cap === 0) updateHover(app, st.primary, hitTest(app, x, y, st.primary.type), x, y);
  const t = cap !== 0 ? cap : st.primary.hovered.length > 0 ? st.primary.hovered[0]! : 0;
  const go = moved && t !== 0 && D.isValid(t) ? I.dispatchEvent(ListenerMaskBit.PointerMove, pointerEvent(app, st, ListenerMaskBit.PointerMove, t, -1), true) : true;
  // The primary button went down in an input: drag selection (continues outside the input; the pressed element may re-render meanwhile, so it is not consulted).
  if (st.primary === st.mouse && go && moved && (st.primary.buttons & 1) !== 0 && st.downTarget !== 0 && D.isValid(st.downTarget)) I.textPointer(1, st.downTarget, x, y, 0, I.inputState().mods);
  else if (st.primary === st.mouse && go && moved && (st.primary.buttons & 1) !== 0) S.textSelectionPointer(1, t, x, y, 0, I.inputState().mods);
  updateCursor(app, st);
}

// cursor-* keywords: the cursor field value is an index into `cursors` of style-fields.json (same order as the cursor enum of style-table).
const CURSOR_NAMES = styleTable.cursor.values;

// Mouse cursor: effective cursor of the deepest element under the pointer (the capturing node while captured); handed to the platform only on change.
function updateCursor(app: UiApp, st: AppState): void {
  const cap = st.primary.capture;
  const t = cap !== 0 ? cap : st.primary.hovered.length > 0 ? st.primary.hovered[0]! : 0;
  const k = t !== 0 && D.isValid(t) ? getNativeHost().cursorOf(t) : 0;
  if (k === st.cursorKind) return;
  st.cursorKind = k;
  app.cursor = CURSOR_NAMES[k] ?? "auto";
  getNativeHost().setCursor(k);
}

// The compositor starts gestures optimistically from presented geometry; the UI thread checks them against its own hit test: the press is vetoed if PointerDown was
// preventDefault-ed (TS claimed the pointer), or the hit target and the gesture node are not on one ancestor chain (overlay, modal or pointer-events block it). Only gesture
// nodes whose presented box contains the point are considered. The UI hit test uses logical layout (without compositor translations): no veto when the target is an ancestor of the gesture node (a dragged-away card).
function vetoGestures(st: AppState, x: number, y: number, press: number, prevented: boolean): void {
  const nodes = nativeGestureNodes();
  if (nodes.length === 0) return;
  const target = st.primary.hovered.length > 0 ? st.primary.hovered[0]! : 0;
  for (const each of nodes) {
    const g = each as number;
    if (!D.isValid(g)) continue;
    const p = presented(g);
    if (p === null || !p.visible || x < p.x || y < p.y || x >= p.x + p.w || y >= p.y + p.h) continue;
    if (!prevented) {
      if (target === 0 || st.primary.hovered.indexOf(g) >= 0) continue;
      let above = false;
      for (let n = D.isValid(g) ? D.parentOf(g) : 0; n !== 0 && D.isValid(n); n = D.parentOf(n)) if (n === target) above = true;
      if (above) continue;
    }
    getNativeHost().gestureCtl(g, 1, press);
  }
}

export function pointerDownAt(app: UiApp, st: AppState, x: number, y: number, button: number, press: number = 0): void {
  moveTo(app, st, x, y);
  const ins = I.inputState();
  ins.keyboard = false;
  if (button === 0) {
    if (st.primary === st.mouse) st.mousePress = press;
    clearActive(st);
    st.primary.pressed = st.primary.hovered;
    for (const n of st.primary.pressed) if (D.isValid(n)) D.setNodeState(n, D.NodeState.Active, true);
  }
  st.primary.buttons |= buttonBit(button);
  const path = st.primary.hovered, t = path.length > 0 ? path[0]! : 0;
  if (button === 0) st.primary.target = t;
  const go = t === 0 || I.dispatchEvent(ListenerMaskBit.PointerDown, pointerEvent(app, st, ListenerMaskBit.PointerDown, t, button), true);
  const at = standing(t, path);
  if (button === 0 && at !== t) st.primary.target = at;
  if (go && st.primary === st.mouse) activatePress(app, st, at, x, y, button);
  if (st.primary !== st.mouse) st.primary.prevented = !go;
  if (button === 2) {
    st.contextMenuHandled = t !== 0 && D.isValid(t)
      ? !I.dispatchEvent(ListenerMaskBit.ContextMenu, pointerEvent(app, st, ListenerMaskBit.ContextMenu, t, 2), true)
      : false;
  }
  if (button === 0 && press !== 0) vetoGestures(st, x, y, press, !go);
}

/** Where the press on `t` acts. A handler of it may have rendered the text of an editor again: the editor still takes the press. */
function standing(t: number, path: readonly number[]): number {
  const root = path.length > 0 ? path[path.length - 1]! : 0;
  for (const n of path)
    for (let c = n; c !== 0 && D.isValid(c); c = D.parentOf(c))
      if (c === root) return n === t || I.textFieldOf(n) !== 0 ? n : t;
  return t;
}

/** When a press counts for a double click: `app.time` is the last frame's and stands still while nothing is drawn. */
function pressTime(app: UiApp, st: AppState): number { return st.stepping ? app.time : performance.now(); }

// Touch dismissal, focus and text selection are committed only on an accepted tap.
function activatePress(app: UiApp, st: AppState, t: number, x: number, y: number, button: number): void {
  const ins = I.inputState();
  if (t === 0 || D.isValid(t)) I.focusFromPointer(t);
  // Click positioning / drag selection / double-click word / triple-click paragraph in an input.
  if (button === 0) {
    const field = t !== 0 && D.isValid(t) ? I.textFieldOf(t) : 0;
    const owner = field === 0 && t !== 0 && D.isValid(t) ? D.parentOf(t) : 0;
    const now = pressTime(app, st);
    const sameTarget = field !== 0 ? field === st.downTarget : owner !== 0 && owner === st.textDown;
    st.downCount = sameTarget && now - st.downTime <= 500 && Math.hypot(x - st.downX, y - st.downY) <= 6
      ? st.downCount + 1 : 1;
    st.downX = x;
    st.downY = y;
    st.downTime = now;
    st.downTarget = field;
    st.textDown = owner;
    if (field === 0) {
      S.textSelectionPointer(0, t, x, y, st.downCount, ins.mods);
    } else {
      I.textPointer(0, t, x, y, st.downCount, ins.mods);
    }
  }
}

/** The innermost of the pressed elements that is still there: the pressed one itself may have been rendered again. */
function left(path: readonly number[]): number {
  for (const n of path) if (D.isValid(n)) return n;
  return 0;
}

function cancelPress(app: UiApp, st: AppState): void {
  const ins = I.inputState();
  if ((st.primary.buttons & 1) === 0) return;
  const target = st.primary.capture || st.primary.target || left(st.primary.pressed);
  const field = st.downTarget;
  clearActive(st);
  st.primary.buttons &= ~1;
  st.primary.target = st.downTarget = st.textDown = st.downCount = st.lastClick = st.clickCount = 0;
  st.primary.capture = 0;
  if (target && D.isValid(target)) {
    const e = pointerEvent(app, st, ListenerMaskBit.PointerCancel, target, 0);
    e.cancelable = false;
    I.dispatchEvent(ListenerMaskBit.PointerCancel, e, true);
  }
  if (field !== 0 && D.isValid(field)) I.textPointer(2, field, st.px, st.py, 0, ins.mods);
  S.textSelectionPointer(2, 0, st.px, st.py, 0, ins.mods);
}

// A press survives only until its first terminal decision. T0 can keep
// consuming the physical contact after the UI has received PointerCancel.
function contactEvent(app: UiApp, st: AppState, kind: number, id: number, press: number, flags: number, x: number, y: number, detail: Float64Array | null): void {
  const ins = I.inputState(), pointers = ins.pointers;
  let c = pointers.get(id);
  if (kind === 17) {
    c = new I.PointerTrack(id, (flags & 255) === 2 ? "pen" : "touch", press, (flags & 256) !== 0);
    pointers.set(id, c);
    if (c.primary) { st.primary = c; ins.primaryId = id; }
    else c.target = hitTest(app, x, y, c.type);
  }
  if (!c || c.press !== press || c.type === "mouse") {
    if (kind === 23 && id === 0 && st.primary === st.mouse && press === st.mousePress) cancelPress(app, st);
    return;
  }
  const terminal = kind === 18 || kind === 23;
  // A contact without pressure hardware reports 0.5 while down.
  c.pressure = detail !== null && detail[0]! > 0 ? detail[0]! : terminal ? 0 : 0.5;
  c.size = detail !== null && detail[1]! > 0 ? 2 * detail[1]! : 1;
  const touch = S.selection().touch ??= new TouchSelection();
  if (kind === 17 ? touch.down(id, x, y, true) : touch.owns(id)) {
    if (kind !== 17) touch.move(id, x, y);
    if (terminal) touch.end(id, kind === 23);
  } else if (c !== st.primary) {
    c.buttons = terminal ? 0 : 1;
    if (kind === 17) { updateHover(app, c, c.target, x, y); c.pressed = c.hovered; }
    else if (kind !== 23 && !c.capture) updateHover(app, c, hitTest(app, x, y, c.type), x, y);
    const target = c.capture || (kind === 23 ? c.target || left(c.pressed) : c.hovered.length ? c.hovered[0]! : 0);
    if (target && D.isValid(target)) {
      const ev = kind === 17 ? ListenerMaskBit.PointerDown : kind === 16 ? ListenerMaskBit.PointerMove : kind === 18 ? ListenerMaskBit.PointerUp : ListenerMaskBit.PointerCancel;
      I.dispatchEvent(ev, sampleEvent(app, c, ev, target, kind === 16 ? -1 : 0, x, y), true);
    }
  } else if (kind === 17) {
    pointerDownAt(app, st, x, y, 0, press);
    if (!c.prevented && c.capture === 0) touch.arm(id, press, c.target, x, y, () => cancelPress(app, st));
  } else if (kind === 16) {
    touch.moved(x, y);
    moveTo(app, st, x, y);
  } else {
    touch.disarm();
    if (kind === 23) cancelPress(app, st);
    else {
      const target = c.prevented ? 0 : standing(st.primary.target, st.primary.pressed);
      if (target !== 0 && D.isValid(target)) activatePress(app, st, target, x, y, 0);
      pointerUpAt(app, st, x, y, 0);
    }
  }
  if (terminal) {
    c.capture = 0;
    updateHover(app, c, 0, x, y);
    pointers.delete(id);
    // Some platforms number the second touch 1. It may outlive the primary contact.
    if (id === 1) pointers.set(1, st.mouse);
    if (st.primary === c) { ins.primaryId = 1; st.primary = st.mouse; }
  }
}

function clearActive(st: AppState): void {
  for (const n of st.primary.pressed) if (D.isValid(n)) D.setNodeState(n, D.NodeState.Active, false);
  st.primary.pressed = [];
}

// Nearest common ancestor of a and b (inclusive); 0 = not in the same tree.
function commonAncestor(a: number, b: number): number {
  const up: number[] = [];
  for (let n = a; n !== 0 && D.isValid(n); n = D.parentOf(n)) up.push(n);
  for (let n = b; n !== 0 && D.isValid(n); n = D.parentOf(n)) if (up.indexOf(n) >= 0) return n;
  return 0;
}

export function pointerUpAt(app: UiApp, st: AppState, x: number | undefined, y: number | undefined, button: number): void {
  if (x !== undefined && y !== undefined) moveTo(app, st, x, y);
  const ins = I.inputState();
  if (button === 0) clearActive(st);
  const bit = buttonBit(button);
  if ((st.primary.buttons & bit) === 0) return;
  st.primary.buttons &= ~bit;
  const cap = st.primary.capture;
  const t = cap !== 0 ? cap : st.primary.hovered.length > 0 ? st.primary.hovered[0]! : 0;
  const down = st.primary.target;
  if (button === 0) st.primary.target = 0;
  if (t !== 0) I.dispatchEvent(ListenerMaskBit.PointerUp, pointerEvent(app, st, ListenerMaskBit.PointerUp, t, button), true);
  if (button === 0 && st.downTarget !== 0 && D.isValid(st.downTarget)) I.textPointer(2, st.downTarget, st.px, st.py, 0, ins.mods);
  if (button === 0) S.textSelectionPointer(2, t, st.px, st.py, 0, ins.mods);
  if (st.primary.buttons === 0) st.primary.capture = 0;
  if (button !== 0 || t === 0 || down === 0 || !D.isValid(down) || !D.isValid(t)) return;
  const c = commonAncestor(down, t);
  if (c === 0) return;
  const now = pressTime(app, st);
  if (c === st.lastClick && now - st.lastClickTime <= 500) st.clickCount++;
  else st.clickCount = 1;
  st.lastClick = c;
  st.lastClickTime = now;
  const e = pointerEvent(app, st, ListenerMaskBit.Click, c, 0);
  e.detail = st.clickCount;
  I.dispatchEvent(ListenerMaskBit.Click, e, true);
  if (st.clickCount === 2 && D.isValid(c)) {
    const d = pointerEvent(app, st, ListenerMaskBit.DblClick, c, 0);
    d.detail = 2;
    I.dispatchEvent(ListenerMaskBit.DblClick, d, true);
  }
}

function wheelPhaseName(phase: number): "none" | "begin" | "update" | "end" | "momentum" | "cancel" {
  if (phase === 1) return "begin";
  if (phase === 2) return "update";
  if (phase === 3) return "end";
  if (phase === 4 || phase === 5) return "momentum";
  if (phase === 6) return "cancel";
  return "none";
}

// phase: WheelPhase (0 one mouse wheel notch; 1-3 trackpad begin, move, release; 4-5 momentum; 6 cancel). pre: container the compositor already scrolled (window wheel; 0 = none).
// Ask first, then scroll: with an onWheel on the pointer path the compositor does not scroll and pre is 0; dispatch Wheel here and scroll only if not preventDefault-ed. A non-zero pre means no wheel listener on the path,
// so the compositor's scroll is the result (no optimistic scroll to undo, hence no reverse compensation).
// Release (3) and cancel (6) are always sent to the compositor: it must release the held container whether or not preventDefault was called or the pointer is still over it.
// fling: the compositor runs momentum after release (test drivers without platform momentum); in a window the platform sends momentum separately.
export function wheelAt(app: UiApp, st: AppState, dx: number, dy: number, phase: number, pre: number, precise: boolean = phase !== 0, fling: boolean = false): void {
  const ends = phase === 3 || phase === 6;
  const t = st.primary.hovered.length > 0 ? st.primary.hovered[0]! : 0;
  if (t !== 0 && D.isValid(t)) {
    const e = pointerEvent(app, st, ListenerMaskBit.Wheel, t, -1);
    e.deltaX = dx;
    e.deltaY = dy;
    e.precise = precise;
    e.phase = wheelPhaseName(phase);
    if (!I.dispatchEvent(ListenerMaskBit.Wheel, e, true)) {
      if (ends) getNativeHost().sceneWheelPhase(0, 0, 0, 6, app.time);
      return;
    }
  }
  if (pre !== 0) return;
  const s = getNativeHost().scrollTarget(hitTest(app, st.px, st.py));
  if (s === 0 && !ends) return;
  const compPhase = ends ? (fling && phase === 3 ? 3 : 6) : phase === 1 || phase === 2 ? phase : 0;
  if (compPhase === 0) getNativeHost().sceneWheel(s, dx, dy, app.time);
  else getNativeHost().sceneWheelPhase(s, dx, dy, compPhase, app.time);
}

/** While a window is open, an exception nothing caught is printed and the windows stay, as on a web page. */
let windows = 0;
const reportUncaught = (error: unknown): void => guard(() => { throw error; });

function stopApp(st: AppState, root: number): void {
  if (!st.active) return;
  st.active = false;
  if (--windows === 0) setUncaughtExceptionFallback(null);
  clearTimeout(st.closing);
  const wait = st.wait;
  st.wait = null;
  if (wait !== null) wait.reject(new Error("lapis: the app is stopped"));
  const stateWait = st.stateWait;
  st.stateWait = null;
  if (stateWait !== null) stateWait.reject(new PlatformError("SYSTEM_POLICY"));
  const unmount = st.unmount;
  st.unmount = null;
  try {
    if (unmount !== null) unmount();
  } finally {
    try {
      if (D.isValid(root)) D.remove(root);
    } finally {
      driveAnimationFrames(false);
      disposeNativeSession();
    }
  }
}

/** Starts the compositor thread, creates the root node and mounts the UI. */
export function run(code: () => number, opts: RunOptions): UiApp {
  const invalidStart = "lapis: run: could not start the compositor (already running, or a bad size)";
  if (getNativeHost().running()) throw new Error(invalidStart);
  const root = D.createElement(D.VIEW);
  const mouse = new I.PointerTrack(1);
  const st: AppState = {
    active: false, wait: null, stateWait: null, stepping: opts.mode !== "vsync", cursorKind: 0, px: -1, py: -1, probe: null, unmount: null, closing: undefined, barriersRead: 0, barriersAtClose: 0, contextMenuHandled: false,
    vw: opts.width, vh: opts.height, lastClick: 0, lastClickTime: 0, clickCount: 0, downTarget: 0, downX: 0, downY: 0, downTime: 0, downCount: 0, textDown: 0, trackpad: { active: 0, scale: 1, rotation: 0, canceled: false, target: 0 }, mouse, scrolledAway: new Set(), primary: mouse, mousePress: 0,
  };
  const app: UiApp = {
    get stopped(): boolean { return !st.active; },
    root,
    state: st,
    frames: 0,
    time: 0,
    presentedFrame: 0,
    cursor: "auto",
    animationEnds: 0,
    exitsDone: 0,
    frameAsync: (dtMs?: number): Promise<void> => frameYielding(app, st, dtMs === undefined ? 16 : dtMs),
    capture: (path: string): void => { ensureLive(st); getNativeHost().capture(path); },
    stop: (): void => stopApp(st, root),
  };
  const clear = opts.clearColor === undefined ? 0xffffffff : opts.clearColor;
  const maxSceneSlots = 1 << 20;
  try {
    getNativeHost().setCustomTitleBar(opts.customTitleBar === true);
    if (st.stepping) getNativeHost().start(opts.width, opts.height, 0, clear, maxSceneSlots);
    else {
      const owner = getNativeSession();
      getNativeHost().startNotified(opts.width, opts.height, 1, clear, maxSceneSlots, (): void => {
        if (!owner.disposed) withSurface(owner, (): void => frameReady(app, st));
      });
    }
  } catch (e) {
    D.remove(root);
    if (e instanceof Error && e.message === "lapis: InvalidConfig") throw new Error(invalidStart);
    throw new Error("lapis: run: could not start the compositor (" + String(e) + ")");
  }
  st.active = true;
  if (windows++ === 0) setUncaughtExceptionFallback(reportUncaught);
  const owner = getNativeSession();
  bindWindowDriver(owner.window, {
    close: () => withSurface(owner, () => app.stop()),
    nativeWindow: () => owner.disposed ? 0n : BigInt(owner.compositor.nativeWindow()),
    setTitle(title: string) {
      if (owner.disposed) throw new PlatformError("SYSTEM_POLICY");
      const r = owner.compositor.setTitle(title);
      if (r === 1) return;
      throw refusal(r);
    },
    async setState(state: WindowStateKind) {
      if (owner.disposed) throw new PlatformError("SYSTEM_POLICY");
      const code = state === "normal" ? 0 : state === "maximized" ? 1 : state === "minimized" ? 2 : 3;
      const r = owner.compositor.setWindowState(code);
      if (r === 1) {
        withSurface(owner, () => syncSurface(st));
        return;
      }
      if (r === 3) {
        await new Promise<void>((resolve, reject) => {
          st.stateWait?.reject(new PlatformError("SYSTEM_POLICY"));
          st.stateWait = { resolve, reject };
          withSurface(owner, () => checkWindowState(st));
        });
        return;
      }
      throw refusal(r);
    },
    async resize(width: number, height: number) {
      if (owner.disposed) throw new PlatformError("SYSTEM_POLICY");
      const r = owner.compositor.resizeWindow(Math.round(width), Math.round(height));
      if (r === 1) {
        withSurface(owner, () => syncSurface(st));
        return;
      }
      throw refusal(r);
    },
    async activate(after?: UserAction) {
      if (owner.disposed) throw new PlatformError("SYSTEM_POLICY");
      if (!owner.compositor.activate(after !== undefined, after?.activationToken ?? "")) {
        throw new PlatformError("UNSUPPORTED_OS", "there is no window that the desktop could bring to the front");
      }
    },
    async protectFromCapture(on: boolean) {
      if (owner.disposed) throw new PlatformError("SYSTEM_POLICY");
      const r = owner.compositor.protectFromCapture(on);
      if (r === 1) return "enforced";
      if (r === 2) return "limited";
      throw new PlatformError(r === 3 ? "INTERNAL" : "UNSUPPORTED_OS");
    },
    async beginMove() {
      if (owner.disposed) throw new PlatformError("SYSTEM_POLICY");
      if (!owner.compositor.titleBar(0)) throw new PlatformError("UNSUPPORTED_OS", "the title bar of this window is the desktop's");
    },
    async showMenu() {
      if (owner.disposed) throw new PlatformError("SYSTEM_POLICY");
      if (!owner.compositor.titleBar(1)) throw new PlatformError("UNSUPPORTED_OS", "the title bar of this window is the desktop's");
    },
  });
  try {
    // The Rust side resets to the default on stop (crates/lapis/src/assets.rs), so set it only when given.
    if (opts.cacheDir !== undefined) getNativeHost().setCacheDir(opts.cacheDir);
    D.setScreenScale(getNativeHost().deviceScale());
    getNativeHost().beginScene(root);
    if (opts.checksum === true) getNativeHost().wantChecksum(true);
    D.setViewport(opts.width);
    const input = I.resetInput();
    input.root = root;
    input.pointers.set(1, st.primary);
    I.registerCopy(S.copyTextSelection);
    I.setWindowMetrics(opts.width, opts.height, getNativeHost().deviceScale());
    syncSurface(st);
    driveAnimationFrames(true);
    st.unmount = render(code, root);
  } catch (e) {
    stopApp(st, root);
    throw e;
  }
  return app;
}

export function ensureLive(st: AppState): void {
  if (!st.active) throw new Error("lapis: the app is stopped");
}

/** Puts the root element (node returned by code()) into parent; returns the unmount function (one root; unmount removes the node). */
function render(code: () => number, parent: number): () => void {
  const owner = scope();
  return owner.run((): (() => void) => {
    const n = code();
    if (n !== 0) D.insert(parent, n, 0);
    return (): void => {
      owner.dispose();
      if (n !== 0 && D.isValid(n)) D.remove(n);
    };
  });
}
