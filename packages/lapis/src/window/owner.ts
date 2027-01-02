import { PlatformError, webError, type PlatformErrorCode, type UserAction } from '@typelith/bindgen-runtime/error';
import { currentOwner } from '../signals/core.js';
import { guard } from '../runtime/callbacks.js';

export { PlatformError, webError, type PlatformErrorCode, type UserAction };

export type WindowStateKind = 'normal' | 'maximized' | 'minimized' | 'fullscreen';

/** Narrow window handle exposed across `@lapisui/core/window-runtime` without pulling in DOM or `#host`. */
export interface ActiveWindow {
  title: string;
  readonly state: WindowStateKind;
  readonly active: boolean;
  readonly closed: Promise<void>;
  close(): void;
  onClose(handler: (e: CloseRequest) => void): () => void;
  setState(state: WindowStateKind): Promise<void>;
  resize(width: number, height: number): Promise<void>;
  activate(after?: UserAction): Promise<void>;
  protectFromCapture(on: boolean): Promise<'enforced' | 'limited'>;
  beginMove(): Promise<void>;
  showMenu(): Promise<void>;
}

/** Synchronous veto event delivered to `win.onClose(...)` before the user closes a window. */
export interface CloseRequest {
  readonly type: 'close-requested';
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}

/** Platform hooks bound onto a `Window` by the active host (`#host`). */
export interface WindowDriver {
  close(): void;
  nativeWindow?(): bigint;
  getUrl?(): URL;
  getTitle?(): string;
  setTitle?(title: string): void;
  setState?(state: WindowStateKind): Promise<void>;
  resize?(width: number, height: number): Promise<void>;
  activate?(after?: UserAction): Promise<void>;
  protectFromCapture?(on: boolean): Promise<'enforced' | 'limited'>;
  beginMove?(): Promise<void>;
  showMenu?(): Promise<void>;
}

export interface WindowControl<S = unknown> {
  readonly state: S;
  readonly openedPromise: Promise<void>;
  readonly closedPromise: Promise<void>;
  resolveOpened: () => void;
  rejectOpened: (error: unknown) => void;
  resolveClosed: () => void;
  openedObserved: boolean;
  settledOpen: boolean;
  ended: boolean;
  titleCache: string;
  driver: WindowDriver | undefined;
  closingController: AbortController | undefined;
  readonly guards: Set<(request: CloseRequest) => void>;
}

export const controls = new WeakMap<ActiveWindow, WindowControl>();
export const openWindows: ActiveWindow[] = [];
let mainWin: ActiveWindow | null = null;
let retainedView: ((win: never) => unknown) | undefined;
let windowFactory: ((options: object) => ActiveWindow) | undefined;
let surfaceWindowFactory: ((options?: object) => ActiveWindow) | undefined;

export function registerWindowFactories(
  openFactory: (options: object) => ActiveWindow,
  surfaceFactory: (options?: object) => ActiveWindow,
): void {
  windowFactory = openFactory;
  surfaceWindowFactory = surfaceFactory;
}

export function getMainWindow<W extends ActiveWindow = ActiveWindow>(): W | null { return mainWin as W | null; }
export function setMainWindow(win: ActiveWindow | null): void { mainWin = win; }
export function getRetainedView<W extends ActiveWindow = ActiveWindow, C = unknown>(): ((win: W) => C) | undefined {
  return retainedView as ((win: W) => C) | undefined;
}
export function setRetainedView<W extends ActiveWindow, C>(view: (win: W) => C): void {
  retainedView = view as unknown as (win: never) => unknown;
}

export function controlOf<S = unknown>(win: ActiveWindow): WindowControl<S> {
  const ctl = controls.get(win);
  if (!ctl) throw new TypeError('Invalid Window instance');
  return ctl as WindowControl<S>;
}

export function makeControl<S>(state: S, initialTitle: string, alreadyOpen: boolean): WindowControl<S> {
  let resolveOpened: () => void = () => {};
  let rejectOpened: (error: unknown) => void = () => {};
  let resolveClosed: () => void = () => {};
  const openedPromise = alreadyOpen
    ? Promise.resolve()
    : new Promise<void>((res, rej) => { resolveOpened = res; rejectOpened = rej; });
  openedPromise.catch(() => {});
  const closedPromise = new Promise<void>(res => { resolveClosed = res; });
  return {
    state,
    openedPromise,
    closedPromise,
    resolveOpened: alreadyOpen ? () => {} : resolveOpened,
    rejectOpened: alreadyOpen ? () => {} : rejectOpened,
    resolveClosed,
    openedObserved: alreadyOpen,
    settledOpen: alreadyOpen,
    ended: false,
    titleCache: initialTitle,
    driver: undefined,
    closingController: undefined,
    guards: new Set(),
  };
}

export function createSurfaceWindow<W extends ActiveWindow = ActiveWindow>(options?: object): W {
  if (!surfaceWindowFactory) throw new Error('Window class is not initialized');
  return surfaceWindowFactory(options) as W;
}

export function windowStateOf<S = unknown>(win: ActiveWindow): S {
  return controlOf<S>(win).state;
}

export function bindWindowDriver(win: ActiveWindow, driver: WindowDriver): void {
  const ctl = controlOf(win);
  if (ctl.ended) return;
  ctl.driver = driver;
}

export function settleWindowOpened(win: ActiveWindow): void {
  const ctl = controlOf(win);
  if (ctl.settledOpen || ctl.ended) return;
  ctl.settledOpen = true;
  ctl.resolveOpened();
}

/** The view of a main window that never opened is not there for the next one. */
function forgetView(win: ActiveWindow): void {
  if (mainWin === win) retainedView = undefined;
}

export function failWindowOpened(win: ActiveWindow, reason: unknown): void {
  const ctl = controlOf(win);
  const error = reason instanceof PlatformError ? reason : new PlatformError('INTERNAL', reason);
  if (!ctl.settledOpen) {
    forgetView(win);
    ctl.settledOpen = true;
    ctl.rejectOpened(error);
    setTimeout(() => {
      if (!ctl.openedObserved) console.error(error);
    }, 0);
  }
  finishWindow(win);
}

export function addCloseGuard(win: ActiveWindow, handler: (e: CloseRequest) => void): () => void {
  const ctl = controlOf(win);
  const owner = currentOwner();
  const entry = (request: CloseRequest): void => guard(() => {
    try { handler(request); } catch (error) { request.preventDefault(); throw error; }
  }, owner);
  if (!ctl.ended) ctl.guards.add(entry);
  return () => { ctl.guards.delete(entry); };
}

/** Runs `onClose` guards synchronously for a user-initiated close. Returns true if prevented. */
export function dispatchCloseGuards(win: ActiveWindow): boolean {
  const ctl = controlOf(win);
  if (ctl.ended || !ctl.driver) return false;
  let prevented = false, dispatching = true;
  const event: CloseRequest = {
    type: 'close-requested',
    get defaultPrevented() { return prevented; },
    preventDefault() { if (dispatching) prevented = true; },
  };
  try {
    for (const ask of [...ctl.guards]) {
      if (ctl.ended) return true;
      ask(event);
    }
  } finally {
    dispatching = false;
  }
  return prevented;
}

/** Dispatches a user-initiated close request through `onClose` guards and closes or cancels. Returns true if prevented. */
export function requestWindowClose(win: ActiveWindow, cancel?: () => void): boolean {
  const ctl = controlOf(win);
  if (ctl.ended || !ctl.driver) return false;
  const prevented = dispatchCloseGuards(win);
  if (!ctl.ended) {
    if (prevented) cancel?.();
    else win.close();
  }
  return prevented;
}

export function finishWindow(win: ActiveWindow): void {
  const ctl = controlOf(win);
  if (ctl.ended) return;
  ctl.ended = true;
  if (!ctl.settledOpen) forgetView(win);
  const idx = openWindows.indexOf(win);
  if (idx >= 0) openWindows.splice(idx, 1);
  if (mainWin === win) mainWin = null;
  ctl.driver = undefined;
  ctl.guards.clear();
  ctl.closingController?.abort();
  if (!ctl.settledOpen) {
    ctl.settledOpen = true;
    ctl.rejectOpened(new PlatformError('SYSTEM_POLICY', 'the window was closed before it opened'));
  }
  ctl.resolveClosed();
}

export function isWindowEnded(win: ActiveWindow): boolean {
  return controlOf(win).ended;
}

/** Internal (UIKit scenes): creates a system-opened `Window` using the retained main view. */
export function openSystemWindow<W extends ActiveWindow = ActiveWindow, C = unknown>(options: object = {}): { win: W; view: (win: W) => C } | undefined {
  if (!retainedView || !windowFactory) return undefined;
  const win = windowFactory(options) as W;
  openWindows.push(win);
  return { win, view: retainedView as unknown as (win: W) => C };
}

export interface SurfaceOwner<W extends ActiveWindow = ActiveWindow> {
  readonly window?: W;
  peekWindow?(): W | undefined;
}
export const surfaceOwners: {
  context?: { getStore(): SurfaceOwner | undefined };
  primary?: SurfaceOwner | undefined;
} = {};

export function isWindowMounted(win: ActiveWindow): boolean {
  const ctl = controls.get(win);
  return ctl !== undefined && !ctl.ended && ctl.driver !== undefined;
}

/** Internal (`@lapisui/core/window-runtime`): the mounted `Window` of the active surface, if any. */
export function activeWindow<W extends ActiveWindow = ActiveWindow>(): W | undefined {
  const owner = surfaceOwners.context?.getStore() ?? surfaceOwners.primary;
  const contextual = owner ? (owner.peekWindow ? owner.peekWindow() : (surfaceWindowFactory ? owner.window : undefined)) : undefined;
  if (contextual && isWindowMounted(contextual)) return contextual as W;
  if (mainWin && isWindowMounted(mainWin)) return mainWin as W;
  for (const win of openWindows) if (isWindowMounted(win)) return win as W;
  return undefined;
}

/** Internal (`@lapisui/core/window-runtime`): `AbortSignal` that aborts when `win` (or the active window) closes. */
export function windowClosing(win?: ActiveWindow): AbortSignal | undefined {
  const target = win ?? activeWindow();
  if (!target) return undefined;
  const ctl = controlOf(target);
  if (!ctl.closingController) {
    ctl.closingController = new AbortController();
    if (ctl.ended) ctl.closingController.abort();
  }
  return ctl.closingController.signal;
}

/** Internal (`@lapisui/core/window-runtime`): native platform handle (e.g. Win32 HWND) of `win` (or the active window), or `0n`. */
export function nativeWindow(win?: ActiveWindow): bigint {
  const target = win ?? activeWindow();
  if (!target) return 0n;
  const ctl = controlOf(target);
  return ctl.ended ? 0n : (ctl.driver?.nativeWindow?.() ?? 0n);
}
