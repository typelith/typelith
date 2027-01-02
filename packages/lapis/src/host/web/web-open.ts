import { renderHost, type App } from '../../runtime/runtime.js';
import type { Child } from '../../types.js';
import type { WindowOptions } from '../../window/surface.js';
import { windowStateOf, type Window, type WindowStateKind } from '../../window/window.js';
import {
  bindWindowDriver, dispatchCloseGuards, failWindowOpened, finishWindow, PlatformError, settleWindowOpened, webError, type UserAction,
} from '../../window/owner.js';
import type { BrowserDocument, BrowserNode, WebHost } from './web.js';

interface BrowserLocation {
  href?: string;
  origin?: string;
  replace?(url: string): void;
}

interface BrowserFullscreenDocument {
  title?: string;
  readyState?: string;
  body?: BrowserNode;
  fullscreenElement?: unknown;
  documentElement?: { requestFullscreen?(): Promise<void> };
  exitFullscreen?(): Promise<void>;
  addEventListener?(name: string, fn: () => void): void;
  removeEventListener?(name: string, fn: () => void): void;
}

interface BrowserTarget {
  document: BrowserFullscreenDocument & Partial<BrowserDocument>;
  location?: BrowserLocation;
  closed?: boolean;
  opener?: unknown;
  innerWidth?: number;
  innerHeight?: number;
  devicePixelRatio?: number;
  open?(url: string, target: string, features: string): BrowserTarget | null;
  close?(): void;
  focus?(): void;
  resizeTo?(width: number, height: number): void;
  addEventListener?(name: string, fn: (event: BeforeUnloadLike) => void): void;
  removeEventListener?(name: string, fn: (event: BeforeUnloadLike) => void): void;
}

interface BeforeUnloadLike {
  defaultPrevented?: boolean;
  returnValue?: unknown;
  preventDefault(): void;
}

const claimedPages = new WeakSet<object>();

export function canOpenWebWindow(): boolean {
  const page = globalThis.window as unknown as BrowserTarget | undefined;
  if (!page?.document) return false;
  if (!claimedPages.has(page)) return Boolean(page.document.body);
  return typeof page.open === 'function';
}

function resolveFallbackUrl(page: BrowserTarget): URL {
  const href = page.location?.href;
  if (href) {
    try { return new URL(href); } catch { /* fall through */ }
  }
  return new URL('http://localhost/');
}

function bindTargetDriver(
  win: Window,
  target: BrowserTarget,
  owned: boolean,
  fallbackUrl: URL,
  onDispose?: () => void,
): void {
  let released = false;
  const state = windowStateOf(win);
  const beforeUnload = (native: BeforeUnloadLike): void => {
    if (dispatchCloseGuards(win)) {
      native.preventDefault();
      native.returnValue = true;
    }
  };
  const onFocus = (): void => state.update({ active: true });
  const onBlur = (): void => state.update({ active: false });
  const onResize = (): void => {
    const next: { innerWidth?: number; innerHeight?: number; devicePixelRatio?: number } = {};
    if (typeof target.innerWidth === 'number') next.innerWidth = target.innerWidth;
    if (typeof target.innerHeight === 'number') next.innerHeight = target.innerHeight;
    if (typeof target.devicePixelRatio === 'number') next.devicePixelRatio = target.devicePixelRatio;
    state.update(next);
  };
  const onFullscreen = (): void => {
    state.update({ state: target.document?.fullscreenElement ? 'fullscreen' : 'normal' });
  };

  target.addEventListener?.('beforeunload', beforeUnload);
  if (owned) {
    target.addEventListener?.('focus', onFocus);
    target.addEventListener?.('blur', onBlur);
    target.addEventListener?.('resize', onResize);
    target.document?.addEventListener?.('fullscreenchange', onFullscreen);
    onResize();
    onFullscreen();
  }
  // WindowProxy.closed survives navigation on popups.
  const timer = owned
    ? setInterval(() => { if (target.closed) release(false); }, 250)
    : undefined;

  function release(closeTarget: boolean): void {
    if (released) return;
    released = true;
    if (timer !== undefined) clearInterval(timer);
    target.removeEventListener?.('beforeunload', beforeUnload);
    if (owned) {
      target.removeEventListener?.('focus', onFocus);
      target.removeEventListener?.('blur', onBlur);
      target.removeEventListener?.('resize', onResize);
      target.document?.removeEventListener?.('fullscreenchange', onFullscreen);
    }
    onDispose?.();
    if (closeTarget && owned && !target.closed) target.close?.();
    finishWindow(win);
  }

  function ensureLive(): void {
    if (released || target.closed) {
      release(false);
      throw new PlatformError('SYSTEM_POLICY');
    }
  }

  bindWindowDriver(win, {
    close: () => release(true),
    getUrl(): URL {
      if (!released && !target.closed) {
        const href = target.location?.href;
        if (href && href !== 'about:blank') {
          try { return new URL(href); } catch { /* fall through */ }
        }
      }
      return fallbackUrl;
    },
    getTitle(): string {
      if (released || target.closed) {
        release(false);
        return '';
      }
      return target.document?.title ?? '';
    },
    setTitle(title: string): void {
      ensureLive();
      try { target.document.title = title; }
      catch (error) { throw webError(error); }
    },
    async setState(nextState: WindowStateKind): Promise<void> {
      ensureLive();
      if (nextState === 'maximized' || nextState === 'minimized') {
        throw new PlatformError('UNSUPPORTED_OS');
      }
      if (nextState === 'fullscreen') {
        if (target.document?.fullscreenElement) {
          state.update({ state: 'fullscreen' });
          return;
        }
        const el = target.document?.documentElement;
        if (typeof el?.requestFullscreen !== 'function') throw new PlatformError('UNSUPPORTED_OS');
        try {
          await el.requestFullscreen();
          state.update({ state: 'fullscreen' });
        } catch (error) {
          throw webError(error);
        }
        return;
      }
      if (!target.document?.fullscreenElement) {
        state.update({ state: 'normal' });
        return;
      }
      if (typeof target.document?.exitFullscreen !== 'function') throw new PlatformError('UNSUPPORTED_OS');
      try {
        await target.document.exitFullscreen();
        state.update({ state: 'normal' });
      } catch (error) {
        throw webError(error);
      }
    },
    async resize(width: number, height: number): Promise<void> {
      ensureLive();
      if (!owned || typeof target.resizeTo !== 'function') {
        throw new PlatformError('UNSUPPORTED_OS');
      }
      try { target.resizeTo(Math.round(width), Math.round(height)); }
      catch (error) { throw webError(error); }
    },
    async activate(after?: UserAction): Promise<void> {
      if (after === undefined) throw new PlatformError('UNSUPPORTED_OPTION', 'a page cannot ask for attention');
      ensureLive();
      target.focus?.();
    },
  });
}

export function openWebWindow(
  createHost: (root: BrowserNode, win: Window) => WebHost,
  win: Window,
  view: (win: Window) => Child,
  options: WindowOptions,
  explicitView: boolean,
): void {
  const page = globalThis.window as unknown as BrowserTarget | undefined;
  if (!page?.document) {
    failWindowOpened(win, new PlatformError('UNSUPPORTED_OS'));
    return;
  }

  if (!claimedPages.has(page)) {
    if (options.customTitleBar) {
      failWindowOpened(win, new PlatformError('UNSUPPORTED_OS'));
      return;
    }
    const doc = page.document as BrowserDocument & BrowserFullscreenDocument;
    if (!doc.body || typeof doc.createElement !== 'function') {
      failWindowOpened(win, new PlatformError('UNSUPPORTED_OS'));
      return;
    }
    claimedPages.add(page);
    const container = doc.createElement('div');
    doc.body.insertBefore(container, null);
    if (options.title !== undefined) doc.title = options.title;
    let app: App;
    try {
      app = renderHost(() => view(win), createHost(container, win), container, options);
    } catch (error) {
      container.parentNode?.removeChild(container);
      failWindowOpened(win, error);
      return;
    }
    bindTargetDriver(win, page, false, resolveFallbackUrl(page), () => {
      app.dispose();
      container.parentNode?.removeChild(container);
    });
    settleWindowOpened(win);
    return;
  }

  if (explicitView) {
    failWindowOpened(win, new PlatformError('UNSUPPORTED_OPTION'));
    return;
  }
  if (options.customTitleBar) {
    failWindowOpened(win, new PlatformError('UNSUPPORTED_OS'));
    return;
  }
  if (typeof page.open !== 'function') {
    failWindowOpened(win, new PlatformError('UNSUPPORTED_OS'));
    return;
  }
  const features: string[] = [];
  for (const key of ['width', 'height'] as const) {
    const value = options[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value <= 0) {
      failWindowOpened(win, new PlatformError('UNSUPPORTED_OPTION'));
      return;
    }
    features.push(key + '=' + value);
  }
  const baseUrl = resolveFallbackUrl(page);
  let route: URL | null = null;
  if (options.url !== undefined) {
    try {
      route = new URL(options.url, baseUrl.href);
    } catch {
      failWindowOpened(win, new PlatformError('UNSUPPORTED_OPTION'));
      return;
    }
    if (route.origin !== baseUrl.origin || (route.protocol !== 'http:' && route.protocol !== 'https:')) {
      failWindowOpened(win, new PlatformError('UNSUPPORTED_OPTION'));
      return;
    }
  }

  let child: BrowserTarget | null = null;
  try {
    child = page.open('about:blank', '_blank', features.join(','));
    if (!child) {
      failWindowOpened(win, new PlatformError('SYSTEM_POLICY'));
      return;
    }
    child.opener = null;
  } catch (error) {
    child?.close?.();
    failWindowOpened(win, webError(error));
    return;
  }

  const popup = child;
  let pendingTitle = options.title;
  let closedEarly = false;
  bindWindowDriver(win, {
    close() {
      closedEarly = true;
      if (!popup.closed) popup.close?.();
      finishWindow(win);
    },
    getUrl: () => route ?? baseUrl,
    getTitle: () => pendingTitle ?? '',
    setTitle(title: string) { pendingTitle = title; },
  });

  if (!route) {
    if (pendingTitle !== undefined) popup.document.title = pendingTitle;
    bindTargetDriver(win, popup, true, baseUrl);
    settleWindowOpened(win);
    return;
  }

  const targetRoute = route;
  void (async () => {
    try {
      popup.location?.replace?.(targetRoute.href);
      const deadline = Date.now() + 30000;
      while (true) {
        if (closedEarly) return;
        if (popup.closed) throw new PlatformError('USER_CANCELLED');
        if (popup.location?.href !== 'about:blank' && popup.document?.readyState !== 'loading') break;
        if (Date.now() >= deadline) throw new PlatformError('SYSTEM_POLICY');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (closedEarly) return;
      if (pendingTitle !== undefined) popup.document.title = pendingTitle;
      bindTargetDriver(win, popup, true, targetRoute);
      settleWindowOpened(win);
    } catch (error) {
      if (!popup.closed) popup.close?.();
      if (!closedEarly) failWindowOpened(win, webError(error));
    }
  })();
}
