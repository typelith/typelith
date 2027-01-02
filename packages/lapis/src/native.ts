import { run, type RunOptions, type UiApp } from './host/native/app.js';
import { createNativeWindowSession, getNativeHost, getNativeSession, withSurface, type NativeWindowSession } from './host/native/native.js';
import type { WindowOptions } from './window/surface.js';
import { NativeHost, NativeElement } from './host/native/adapter.js';
import { renderHost, onRebuild } from './runtime/runtime.js';
import { Scope, defer } from './signals/index.js';
import * as D from './host/native/session.js';
import type { Child } from './types.js';
import type { App } from './runtime/runtime.js';
import type { Element } from './dom/dom-types.js';
import type { RenderOptions, Window } from './window/window.js';
import {
  failWindowOpened, finishWindow, isWindowEnded, openSystemWindow, openWindows, PlatformError, settleWindowOpened, type PlatformErrorCode,
} from './window/owner.js';
import { ensureWindowRegistered } from './window/window-class.js';
export { NativeHost, NativeElement, iconNames } from './host/native/adapter.js';
export { requestAnimationFrame, cancelAnimationFrame } from './host/window/raf.js';
export { parseColor, keyframes } from './styling/native-style.js';

export function renderNative(fn: () => Child, target: number, options?: RenderOptions): App {
  ensureWindowRegistered();
  return renderHost(fn, new NativeHost(target), target, options);
}
export function nativeNode(element: Element): number {
  if (!(element instanceof NativeElement)) throw new TypeError('Expected a native Lapis element');
  return element.node;
}
export function rootNode(fn: () => Child, onMount?: (app: App, host: NativeHost) => void, options?: RenderOptions, attachedWindow?: Window): number {
  const root = D.createElement(1), host = new NativeHost(root, attachedWindow), app = renderHost(fn, host, root, options);
  // A single child is hoisted into the caller's parent (run() inserts it); refresh() re-hoists its replacement in place. Once there was
  // not exactly one, the root itself stands there, for good.
  const hoisted = (): number => { const children = host.children(root); return children.length === 1 && D.kindOf(children[0]!) !== D.MARKER ? children[0]! : root; };
  let result = hoisted(), parent = 0, next = 0;
  host.root = result;
  onRebuild(app, {
    before: () => { if (result !== root && D.isValid(result)) { parent = D.parentOf(result); next = D.nextSiblingOf(result); } else parent = 0; },
    after: () => {
      if (result === root) return;
      const fresh = hoisted();
      if (parent !== 0 && D.isValid(parent)) {
        D.insert(parent, fresh, next !== 0 && D.isValid(next) && D.parentOf(next) === parent ? next : 0);
        // The re-hoisted root bypasses the host: tell the accessibility semantics
        host.a11y.semantics?.inserted(parent, fresh, null);
      }
      result = fresh; host.root = fresh;
    },
  });
  if (Scope.current()) defer(() => { app.dispose(); if (D.isValid(root)) D.remove(root); });
  onMount?.(app, host);
  return result;
}

export function mountSurface(
  fn: () => Child,
  options: WindowOptions,
  step: boolean,
  checksum: boolean,
  mounted: (root: App, host: NativeHost) => void,
  attachedWindow?: Window,
): UiApp {
  ensureWindowRegistered();
  const config: RunOptions = {
    width: options.width ?? 800,
    height: options.height ?? 600,
    clearColor: options.clearColor ?? 0xffffffff,
    mode: step ? 'step' : 'vsync',
    checksum,
    customTitleBar: options.customTitleBar === true,
  };
  if (options.cacheDir !== undefined) config.cacheDir = options.cacheDir;
  return run(() => rootNode(fn, mounted, options, attachedWindow), config);
}

export function renderSelected(fn: () => Child, target: Element, options?: RenderOptions): App {
  if (!(target instanceof NativeElement)) throw new TypeError('Expected a native Lapis element');
  return renderNative(fn, target.node, options);
}

const activeNativeWindows = new Set<Window>();
let sceneMode: 'unchecked' | 'uikit' | 'single' = 'unchecked';
let pendingFirstScene: { win: Window; view: (win: Window) => Child; options: WindowOptions } | undefined;
const queuedSceneIds: number[] = [];
const liveScenes = new Map<number, { owner: NativeWindowSession; stop: () => void }>();

function pruneClosedNativeWindows(): void {
  for (const w of [...activeNativeWindows]) {
    if (!openWindows.includes(w)) activeNativeWindows.delete(w);
  }
}

export function canOpenHostWindow(): boolean {
  pruneClosedNativeWindows();
  return activeNativeWindows.size === 0;
}

async function driveNativeWindow(
  win: Window,
  view: (win: Window) => Child,
  options: WindowOptions,
  owner: NativeWindowSession,
  sceneId?: number,
): Promise<void> {
  let ui: UiApp;
  try {
    ui = mountSurface(() => view(win), options, false, false, () => {}, win);
  } catch (error) {
    activeNativeWindows.delete(win);
    if (sceneId !== undefined) liveScenes.delete(sceneId);
    failWindowOpened(win, error);
    return;
  }
  if (sceneId !== undefined) {
    liveScenes.set(sceneId, { owner, stop: () => withSurface(owner, () => ui.stop()) });
  }
  const err = owner.compositor.windowError();
  if (typeof err === 'string' && err.length > 0) {
    const sep = err.indexOf(':');
    const code = (sep > 0 ? err.slice(0, sep) : 'INTERNAL') as PlatformErrorCode;
    const msg = sep > 0 ? err.slice(sep + 1) : err;
    activeNativeWindows.delete(win);
    if (sceneId !== undefined) liveScenes.delete(sceneId);
    failWindowOpened(win, new PlatformError(code, msg));
    ui.stop();
    return;
  }
  if (options.title !== undefined && owner.compositor.hasWindow()) {
    owner.compositor.setTitle(options.title);
  }
  settleWindowOpened(win);
  try {
    while (!ui.stopped && (sceneId === undefined || liveScenes.has(sceneId))) {
      await ui.frameAsync();
    }
  } catch (error) {
    if (!ui.stopped && !owner.disposed) throw error;
  } finally {
    if (sceneId !== undefined) liveScenes.delete(sceneId);
    activeNativeWindows.delete(win);
    if (!ui.stopped) ui.stop();
    finishWindow(win);
  }
}

function handleSceneEvent(id: number): void {
  if (id > 0) {
    let target: { win: Window; view: (win: Window) => Child; options: WindowOptions } | undefined;
    if (pendingFirstScene) {
      const candidate = pendingFirstScene;
      pendingFirstScene = undefined;
      if (isWindowEnded(candidate.win)) {
        const sys = openSystemWindow<Window, Child>();
        if (!sys) return;
        activeNativeWindows.add(sys.win);
        target = { win: sys.win, view: sys.view, options: {} };
      } else {
        target = candidate;
      }
    } else {
      const sys = openSystemWindow<Window, Child>();
      if (!sys) return;
      activeNativeWindows.add(sys.win);
      target = { win: sys.win, view: sys.view, options: {} };
    }
    const owner = createNativeWindowSession(id);
    owner.window = target.win;
    const { win, view, options } = target;
    void withSurface(owner, () => driveNativeWindow(win, view, options, owner, id));
  } else {
    const active = liveScenes.get(-id);
    liveScenes.delete(-id);
    active?.stop();
  }
}

export function openHostWindow(
  win: Window,
  view: (win: Window) => Child,
  options: WindowOptions,
  _explicitView: boolean,
): void {
  pruneClosedNativeWindows();
  if (activeNativeWindows.size > 0) {
    failWindowOpened(win, new PlatformError('NOT_IMPLEMENTED'));
    return;
  }
  if (sceneMode === 'unchecked') {
    const accepted = Boolean(getNativeHost().watchScenes((id: number): void => {
      if (sceneMode === 'unchecked') queuedSceneIds.push(id);
      else handleSceneEvent(id);
    }));
    sceneMode = accepted ? 'uikit' : 'single';
  }
  if (sceneMode === 'uikit') {
    if (options.customTitleBar) {
      failWindowOpened(win, new PlatformError('UNSUPPORTED_OS'));
      return;
    }
    activeNativeWindows.add(win);
    pendingFirstScene = { win, view, options };
    for (const id of queuedSceneIds.splice(0)) handleSceneEvent(id);
    return;
  }
  activeNativeWindows.add(win);
  const owner = getNativeSession();
  owner.window = win;
  void withSurface(owner, () => driveNativeWindow(win, view, options, owner));
}
