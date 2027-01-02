/** Browser metrics feed the shared reactive Window without modifying browser globals. */
import { WindowState, defaultWindowData, windowStateOf } from '../../window/window.js';
import type { Window, WindowData, RenderOptions } from '../../window/window.js';
import { watchTouches } from './web-touch.js';
import { ImageQueue } from '../resources/image-queue.js';
import type { Element, Navigation } from '../../dom/dom-types.js';
interface Source { addEventListener?(name: string, fn: (event: never) => void, options?: { capture?: boolean }): void; removeEventListener?(name: string, fn: (event: never) => void, options?: { capture?: boolean }): void }
interface Media extends Source { matches: boolean }
export interface WindowSource extends Source {
  requestAnimationFrame?(fn: () => void): number;
  innerWidth?: number; innerHeight?: number; devicePixelRatio?: number;
  visualViewport?: Source & { width: number; height: number; offsetTop: number; scale?: number };
  matchMedia?(query: string): Media;
  getComputedStyle?(node: unknown): { display: string; fontSize: string; paddingTop: string; paddingRight: string; paddingBottom: string; paddingLeft: string; borderTopWidth: string; borderRightWidth: string; borderBottomWidth: string; borderLeftWidth: string; boxSizing: string; maxWidth: string; maxHeight: string; borderTopLeftRadius: string; borderTopRightRadius: string; borderBottomRightRadius: string; borderBottomLeftRadius: string; overflowX: string; overflowY: string; pointerEvents: string; visibility: string; clipPath: string; getPropertyValue(name: string): string };
  navigation?: Navigation;
  Window?: unknown;
}
export interface WindowDocument extends Source {
  visibilityState?: string; hasFocus?(): boolean; documentElement?: unknown; fullscreenElement?: unknown; body: WebLayerNode;
  createElement(tag: string): WebLayerNode;
}
/** The DOM operations the window needs for its probe element. */
export interface WebLayerNode extends Element {
  parentNode: WebLayerNode | null;
  style: { [key: string]: string };
  insertBefore(child: WebLayerNode, before: WebLayerNode | null): void; removeChild(child: WebLayerNode): void;
}
export function webImages(win: WindowSource | null): ImageQueue<string> {
  return new ImageQueue<string>(async blob => URL.createObjectURL(blob), url => URL.revokeObjectURL(url),
    tick => { if (win?.requestAnimationFrame) win.requestAnimationFrame(tick); else setTimeout(tick, 16); });
}
export class WebWindow {
  readonly images: ImageQueue<string>;
  count = 0;
  /** Layer roots, created by the first host that needs them. */
  layers: unknown;
  readonly state: WindowState;
  readonly dedicated: boolean;
  private readonly stops: (() => void)[] = [];
  private readonly extras = new Map<string, () => void>();
  constructor(
    readonly win: WindowSource,
    readonly doc: WindowDocument,
    options: RenderOptions,
    root: () => Element,
    topLayer: () => Element,
    attachedWindow?: Window,
  ) {
    this.images = webImages(win);
    this.dedicated = attachedWindow !== undefined;
    const browserNav = () => {
      const navigation = this.win.navigation;
      if (!navigation) throw new Error('window.navigation: this browser has no Navigation API');
      return navigation;
    };
    if (attachedWindow) {
      const state = windowStateOf(attachedWindow);
      state.bindSurface(root, topLayer, browserNav);
      this.state = state;
    } else {
      this.state = new WindowState(options, root, topLayer, browserNav);
    }
  }
  start(): void {
    const doc = this.doc, probe = doc.createElement('div');
    probe.style.position = 'absolute'; probe.style.visibility = 'hidden'; probe.style.pointerEvents = 'none';
    probe.style.paddingTop = 'env(safe-area-inset-top)'; probe.style.paddingRight = 'env(safe-area-inset-right)'; probe.style.paddingBottom = 'env(safe-area-inset-bottom)'; probe.style.paddingLeft = 'env(safe-area-inset-left)';
    doc.body.insertBefore(probe, null);
    const stop = watchWindow(this, probe, doc.documentElement ?? doc.body);
    this.stops.push(() => { stop(); probe.parentNode?.removeChild(probe); });
    const style = this.win.getComputedStyle;
    if (style) this.stops.push(watchTouches(doc, element => style.call(this.win, element)));
  }
  /** Extra per-window DOM created lazily (layer roots); removed when the last render ends. */
  keep(name: string, cleanup: () => void): void { this.extras.set(name, cleanup); }
  stop(): void {
    this.images.dispose();
    for (const stop of this.stops.splice(0)) stop();
    for (const cleanup of this.extras.values()) cleanup();
    this.extras.clear(); this.layers = undefined;
  }
}
const windows = new WeakMap<object, WebWindow>();
export function acquireWebWindow(
  win: WindowSource,
  doc: WindowDocument,
  options: RenderOptions,
  root: () => Element,
  topLayer: (window: WebWindow) => Element,
  attachedWindow?: Window,
): WebWindow {
  if (attachedWindow) {
    const made: WebWindow = new WebWindow(win, doc, options, root, () => topLayer(made), attachedWindow);
    made.count = 1;
    made.start();
    return made;
  }
  let entry = windows.get(win);
  if (!entry) { const made: WebWindow = new WebWindow(win, doc, options, root, () => topLayer(made)); entry = made; windows.set(win, entry); }
  if (entry.count++ === 0) entry.start();
  return entry;
}
export function releaseWebWindow(entry: WebWindow): void {
  if (--entry.count === 0) {
    entry.stop();
    if (!entry.dedicated) windows.delete(entry.win);
  }
}
function watchWindow(window: WebWindow, probe: unknown, root: unknown): () => void {
  const win = window.win, doc = window.doc, env = window.state;
  const subscriptions: (() => void)[] = [];
  let queued = false, alive = true;
  const schedule = (): void => {
    if (queued) return; queued = true;
    const deliver = (): void => { queued = false; if (alive) update(); };
    if (win.requestAnimationFrame) win.requestAnimationFrame(deliver); else deliver();
  };
  const listen = (source: Source | undefined, name: string, run = schedule): void => { source?.addEventListener?.(name, run); subscriptions.push(() => source?.removeEventListener?.(name, run)); };
  const dark = win.matchMedia?.('(prefers-color-scheme: dark)'), motion = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const fine = win.matchMedia?.('(pointer: fine)'), coarse = win.matchMedia?.('(pointer: coarse)');
  const hover = win.matchMedia?.('(hover: hover)');
  listen(fine, 'change'); listen(coarse, 'change'); listen(hover, 'change');
  let ratio: Media | undefined;
  // window-inactive: variants: the generated CSS keys them on :root[data-lapis-window-inactive].
  const marked = root as { setAttribute?(name: string, value: string): void; removeAttribute?(name: string): void };
  const isActive = (): boolean => doc.visibilityState !== 'hidden' && (doc.hasFocus?.() ?? true);
  const currentState = (): 'fullscreen' | 'normal' => doc.fullscreenElement ? 'fullscreen' : 'normal';
  const mark = (active: boolean): void => { if (active) marked.removeAttribute?.('data-lapis-window-inactive'); else marked.setAttribute?.('data-lapis-window-inactive', ''); };
  // Needs no layout, so it does not wait for the frame: a control that loses focus because the window did can tell at once.
  const activity = (): void => { const active = isActive(); env.update({ active }); mark(active); };
  const fullscreen = (): void => { env.update({ state: currentState() }); schedule(); };
  const update = (): void => {
    const current = env.data.peek(), visual = win.visualViewport;
    const height = win.innerHeight ?? current.innerHeight;
    // A zoom (pinch, or iOS zooming into a focused field) shrinks the visual viewport too: in layout pixels it is height * scale.
    // Zoomed, offsetTop is the pan and says nothing about the keyboard; under one pixel is rounding.
    const scale = visual?.scale ?? 1, covered = visual ? height - visual.height * scale - (scale === 1 ? visual.offsetTop : 0) : 0;
    const keyboardHeight = covered >= 1 ? covered : 0;
    const css = win.getComputedStyle?.(probe), font = win.getComputedStyle?.(root);
    const data: WindowData = {
      innerWidth: win.innerWidth ?? current.innerWidth, innerHeight: height, devicePixelRatio: win.devicePixelRatio ?? current.devicePixelRatio,
      colorScheme: dark?.matches ? 'dark' : 'light', reducedMotion: motion?.matches ?? false,
      primaryPointer: coarse?.matches ? 'coarse' : fine?.matches ? 'fine' : fine ? 'none' : current.primaryPointer,
      canHover: hover?.matches ?? current.canHover,
      highContrast: current.highContrast, maxFps: current.maxFps,
      fontScale: font ? parseFloat(font.fontSize) / 16 : 1,
      safeArea: css ? { top: parseFloat(css.paddingTop) || 0, right: parseFloat(css.paddingRight) || 0, bottom: parseFloat(css.paddingBottom) || 0, left: parseFloat(css.paddingLeft) || 0 } : current.safeArea,
      keyboard: { height: keyboardHeight, visible: keyboardHeight > 0 },
      active: isActive(),
      state: currentState(),
      titleBarArea: defaultWindowData.titleBarArea,
    };
    env.update(data);
    mark(data.active);
    if (ratio) ratio.removeEventListener?.('change', schedule);
    ratio = win.matchMedia?.(`(resolution: ${data.devicePixelRatio}dppx)`); ratio?.addEventListener?.('change', schedule);
  };
  listen(win, 'resize');
  for (const run of [activity, schedule]) { listen(win, 'focus', run); listen(win, 'blur', run); listen(doc, 'visibilitychange', run); }
  listen(doc, 'fullscreenchange', fullscreen);
  listen(win.visualViewport, 'resize'); listen(win.visualViewport, 'scroll'); listen(dark, 'change'); listen(motion, 'change');
  update();
  return () => { alive = false; for (const dispose of subscriptions) dispose(); ratio?.removeEventListener?.('change', schedule); marked.removeAttribute?.('data-lapis-window-inactive'); };
}
