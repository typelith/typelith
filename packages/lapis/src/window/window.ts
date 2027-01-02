/** Per-window reactive state and render-root scope tracking (kept free of `#host` so `runtime.ts` and `theme.ts` have no cycle). */
import { Scope, signal, computed, batch, defer } from '../signals/index.js';
import type { ReadonlySignal, Signal } from '../signals/index.js';
import { endingScope } from '../signals/core.js';
import type { Element, SafeArea, KeyboardState, Selection, PointerInfo, Navigation } from '../dom/dom-types.js';
import { memoryNavigation } from './window-navigation.js';
import type { WindowMetrics } from '../protocol/window-metrics.gen.js';
import type { WindowOptions } from './surface.js';
import type { Window } from './window-class.js';
import {
  controlOf as rawControlOf, getMainWindow, PlatformError,
  type CloseRequest, type PlatformErrorCode, type UserAction, type WindowStateKind,
} from './owner.js';

export { PlatformError, type PlatformErrorCode, type UserAction, type CloseRequest, type WindowStateKind };
export type { SafeArea, KeyboardState, PointerInfo, Window };

export function windowStateOf(win: Window): WindowState { return rawControlOf<WindowState>(win).state; }

export interface TitleBarArea { readonly left: number; readonly right: number; readonly height: number }

/** The tracked data members of a window (everything except root / topLayer / navigation). */
export interface WindowData {
  readonly primaryPointer: 'fine' | 'coarse' | 'none'; readonly canHover: boolean;
  readonly innerWidth: number; readonly innerHeight: number; readonly devicePixelRatio: number;
  readonly colorScheme: 'light' | 'dark'; readonly reducedMotion: boolean; readonly fontScale: number;
  readonly highContrast: boolean; readonly maxFps: number;
  readonly safeArea: SafeArea; readonly keyboard: KeyboardState; readonly active: boolean;
  readonly state: WindowStateKind; readonly titleBarArea: TitleBarArea;
}
export const defaultWindowData: WindowData = {
  primaryPointer: 'fine', canHover: true, innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1,
  colorScheme: 'light', reducedMotion: false, fontScale: 1, highContrast: false, maxFps: 0,
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, keyboard: { height: 0, visible: false },
  active: true, state: 'normal', titleBarArea: { left: 0, right: 0, height: 0 },
};
/** The window data of one WindowMetrics publication (the lith::sab mirror's row; primaryPointer 0 fine, 1 coarse, 2 none). */
export function windowDataOf(m: WindowMetrics): WindowData {
  return {
    innerWidth: m.innerWidth, innerHeight: m.innerHeight, devicePixelRatio: m.devicePixelRatio, maxFps: m.maxFps,
    safeArea: { top: m.safeAreaTop, right: m.safeAreaRight, bottom: m.safeAreaBottom, left: m.safeAreaLeft },
    keyboard: { height: m.keyboardHeight, visible: m.keyboardHeight > 0, durationMs: m.keyboardDurationMs, curve: m.keyboardCurve },
    fontScale: m.fontScale, colorScheme: m.dark ? 'dark' : 'light', highContrast: m.highContrast,
    primaryPointer: m.primaryPointer === 1 ? 'coarse' : m.primaryPointer === 2 ? 'none' : 'fine', canHover: m.canHover,
    reducedMotion: m.reducedMotion, active: m.active,
    state: m.state === 1 ? 'maximized' : m.state === 2 ? 'minimized' : m.state === 3 ? 'fullscreen' : 'normal',
    titleBarArea: (m.titleBarLeft > 0 || m.titleBarHeight > 0)
      ? { left: m.titleBarLeft, right: 0, height: m.titleBarHeight }
      : defaultWindowData.titleBarArea,
  };
}
export const windowDataKeys = [
  'innerWidth', 'innerHeight', 'devicePixelRatio', 'colorScheme', 'reducedMotion', 'fontScale',
  'highContrast', 'maxFps', 'safeArea', 'keyboard', 'active', 'state', 'titleBarArea',
] as const;
const trackedKeys = [...windowDataKeys, 'primaryPointer', 'canHover'] as const;

export interface ThemeData {
  colors: Readonly<Record<string, string | { light: string; dark: string }>>;
  spacing: Readonly<Record<string, number>>; radius: Readonly<Record<string, number>>; fontSize: Readonly<Record<string, number>>;
  shadow: Readonly<Record<string, string>>; screens: Readonly<Record<string, number>>; containers: Readonly<Record<string, number>>;
}
/** `url`: initial history URL of the in-memory navigation (hosts without a browser; deep links). */
export interface RenderOptions {
  links?: import('../interaction/link.js').LinkActivationService | undefined;
  window?: Partial<WindowData> | undefined;
  theme?: Partial<ThemeData> | undefined;
  url?: string | undefined;
}

export function unmountedElement(): never {
  throw new Error('Window is not mounted');
}

export function parseWindowUrl(raw: string): URL {
  try { return new URL(raw); }
  catch { return new URL(raw, 'http://localhost'); }
}

export function sameWindowValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  for (const key of Object.keys(left)) if (left[key] !== right[key]) return false;
  return Object.keys(left).length === Object.keys(right).length;
}

let createStateWindow: ((state: WindowState, options?: WindowOptions) => Window) | undefined;
export function installStateWindowFactory(factory: (state: WindowState, options?: WindowOptions) => Window): void {
  createStateWindow = factory;
}

/** Per-window state shared by every render root in that window. Hosts own how data, root and topLayer are produced. */
export class WindowState {
  readonly data: Signal<WindowData>;
  readonly effectiveScheme = signal<'light' | 'dark'>('light');
  /** The `Window` instance backed by this state. */
  readonly view: Window;
  /** Arbitrary per-window extensions (portal layer stack, navigation snapshots) keyed by their owner module. */
  readonly slots = new Map<object, unknown>();
  /** The host's static text selection (`window.getSelection()`); hosts without one leave it undefined. */
  selection?: () => Selection | null;
  private rootFn: () => Element;
  private topLayerFn: () => Element;
  private navFn: () => Navigation;
  private readonly initialUrl: string;
  private readonly browserBoundField: boolean;
  private browserBoundMutable: boolean;
  /** Browsers follow a[href] themselves. Other windows lazily own their history. */
  get followsLinks(): boolean { return !this.browserBoundMutable; }
  get root(): () => Element { return this.rootFn; }
  get topLayer(): () => Element { return this.topLayerFn; }
  get navigation(): () => Navigation { return this.navFn; }

  constructor(
    options: RenderOptions,
    root: () => Element = unmountedElement,
    topLayer: () => Element = unmountedElement,
    browser?: () => Navigation,
    existingWindow?: Window,
  ) {
    this.initialUrl = options.url ?? '/';
    this.browserBoundField = browser !== undefined;
    this.browserBoundMutable = this.browserBoundField;
    this.rootFn = root;
    this.topLayerFn = topLayer;
    this.navFn = browser ?? memoryNavigation(options.url);
    this.data = signal({ ...defaultWindowData, ...options.window });
    if (existingWindow !== undefined) {
      this.view = existingWindow;
    } else {
      if (!createStateWindow) throw new Error('Window class is not initialized');
      this.view = createStateWindow(this, options);
    }
  }

  /** Attaches the mounted host's root, topLayer and optional browser navigation to a pre-created `Window`'s state. */
  bindSurface(root: () => Element, topLayer: () => Element, browser?: () => Navigation): void {
    this.rootFn = root;
    this.topLayerFn = topLayer;
    if (browser !== undefined) {
      this.browserBoundMutable = true;
      this.navFn = browser;
    }
  }

  currentUrl(): string {
    if (!this.browserBoundMutable) return this.navFn().currentEntry?.url ?? this.initialUrl;
    try { return this.navFn().currentEntry?.url ?? this.initialUrl; }
    catch { return this.initialUrl; }
  }

  update(data: Partial<WindowData>): void {
    const current = this.data.peek();
    let changed = false;
    for (const key of trackedKeys) if (key in data && !sameWindowValue(current[key], data[key])) changed = true;
    if (!changed) return;
    batch(() => { this.data.value = { ...current, ...data }; });
    if (data.colorScheme !== undefined && data.colorScheme !== current.colorScheme) systemSchemeListener?.(this);
  }
}

let systemSchemeListener: ((window: WindowState) => void) | undefined;
/** Internal (theme): called when a window's system color scheme changes. */
export function onSystemColorScheme(fn: (window: WindowState) => void): void { systemSchemeListener = fn; }

/** One `render` or `Window.open` root: its window, options and the host-specific renderer (kept opaque here). */
export class RenderRoot {
  constructor(readonly window: WindowState, readonly options: RenderOptions, readonly renderer: unknown) {}
  /** The scope of everything this render has; it ends with the window. */
  owner: Scope | undefined;
  private readonly widths = new Map<number, ReadonlySignal<boolean>>();
  /** Whether the window is at least that wide. Tracked: it changes where the width crosses `min`, not with every width. */
  atLeast(min: number): boolean {
    const known = this.widths.get(min);
    if (known !== undefined) return known.value;
    // Not mounted yet, or closed: a cleanup may still ask.
    if (this.owner === undefined || this.owner.disposed) return this.window.view.innerWidth >= min;
    // It outlives the reader that asked first.
    const wide = this.owner.run(() => computed(() => this.window.view.innerWidth >= min));
    this.widths.set(min, wide);
    return wide.value;
  }
  /** Run an event handler with this root as the fallback context of `Window.xxx`. */
  event<T>(fn: () => T): T { const previous = eventRoot; eventRoot = this; try { return fn(); } finally { eventRoot = previous; } }
}

const roots = new WeakMap<Scope, RenderRoot>();
/** The open roots, in the order they were mounted. */
const openRoots = new Set<RenderRoot>();
let eventRoot: RenderRoot | undefined;

export function provideRoot(root: RenderRoot): void {
  const owner = Scope.current();
  if (!owner) throw new Error('RenderRoot requires an active Scope');
  root.owner = owner;
  roots.set(owner, root);
  openRoots.add(root);
  defer(() => openRoots.delete(root));
}
export function findRoot(): RenderRoot | undefined { return scopeRoot() ?? eventRoot; }
function scopeRoot(from = Scope.current()): RenderRoot | undefined {
  for (let owner = from; owner; owner = owner.parent) { const value = roots.get(owner); if (value) return value; }
  return undefined;
}
/** Runs `fn` in a scope of `root`: the current one, or, outside its tree (an event handler), that of the whole render. What `fn` makes finds
 *  its window again whenever it runs later. */
export function inRoot<T>(root: RenderRoot, fn: () => T): T { return scopeRoot() === root || root.owner === undefined ? fn() : root.owner.run(fn); }
/** Runs `fn` in the window of the caller; after an `await`, where there is none, in the main window (or oldest open root). undefined, and `fn`
 *  does not run, when no window is open any more. For what an app does without a component: a notification, a question, a menu. */
export function inWindow<T>(fn: () => T): T | undefined {
  const root = findRoot();
  if (root !== undefined && openRoots.has(root)) return fn();
  const main = getMainWindow<Window>();
  if (main !== null) {
    for (const candidate of openRoots) if (candidate.window.view === main) return candidate.event(fn);
  }
  for (const first of openRoots) return first.event(fn);
  return undefined;
}
/** `fn`, to be called later, in the window it is bound in now; not at all once that one is closed. */
export function boundToWindow<A extends unknown[], T>(fn: (...args: A) => T): (...args: A) => T | undefined {
  const root = currentRoot();
  return (...args) => openRoots.has(root) ? root.event(() => fn(...args)) : undefined;
}
/** Also in a cleanup, which asks the window of what it cleans up. */
export function currentRoot(): RenderRoot {
  const root = findRoot() ?? scopeRoot(endingScope());
  if (root === undefined) throw new Error('Window requires a render scope or a UI event');
  return root;
}
