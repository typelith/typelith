/** The DOM `Window` subset plus Lapis members. `Window.xxx` reads the window of the nearest render root. */
import { Scope, signal, computed, batch, defer } from '../signals/index.js';
import type { ReadonlySignal, Signal } from '../signals/index.js';
import { endingScope } from '../signals/core.js';
import type { Element, Window as WindowMembers, SafeArea, KeyboardState, Selection, PointerInfo } from '../dom/dom-types.js';
import type { Navigation } from '../dom/dom-types.js';
import { memoryNavigation } from './window-navigation.js';
import type { WindowMetrics } from '../protocol/window-metrics.gen.js';

export type { SafeArea, KeyboardState, PointerInfo };
/** The tracked data members of a window (everything except root / topLayer / navigation). */
export interface WindowData {
  readonly primaryPointer: 'fine' | 'coarse' | 'none'; readonly canHover: boolean;
  readonly innerWidth: number; readonly innerHeight: number; readonly devicePixelRatio: number;
  readonly colorScheme: 'light' | 'dark'; readonly reducedMotion: boolean; readonly fontScale: number;
  readonly highContrast: boolean; readonly maxFps: number;
  readonly safeArea: SafeArea; readonly keyboard: KeyboardState; readonly active: boolean;
}
export const defaultWindowData: WindowData = { primaryPointer: 'fine', canHover: true, innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1, colorScheme: 'light', reducedMotion: false, fontScale: 1, highContrast: false, maxFps: 0, safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, keyboard: { height: 0, visible: false }, active: true };
/** The window data of one WindowMetrics publication (the lith::sab mirror's row; primaryPointer 0 fine, 1 coarse, 2 none). */
export function windowDataOf(m: WindowMetrics): WindowData {
  return {
    innerWidth: m.innerWidth, innerHeight: m.innerHeight, devicePixelRatio: m.devicePixelRatio, maxFps: m.maxFps,
    safeArea: { top: m.safeAreaTop, right: m.safeAreaRight, bottom: m.safeAreaBottom, left: m.safeAreaLeft },
    keyboard: { height: m.keyboardHeight, visible: m.keyboardHeight > 0, durationMs: m.keyboardDurationMs, curve: m.keyboardCurve },
    fontScale: m.fontScale, colorScheme: m.dark ? 'dark' : 'light', highContrast: m.highContrast,
    primaryPointer: m.primaryPointer === 1 ? 'coarse' : m.primaryPointer === 2 ? 'none' : 'fine', canHover: m.canHover,
    reducedMotion: m.reducedMotion, active: m.active,
  };
}
export const windowDataKeys = ['innerWidth', 'innerHeight', 'devicePixelRatio', 'colorScheme', 'reducedMotion', 'fontScale', 'highContrast', 'maxFps', 'safeArea', 'keyboard', 'active'] as const;
const trackedKeys = [...windowDataKeys, 'primaryPointer', 'canHover'] as const;
export interface ThemeData {
  colors: Readonly<Record<string, string | { light: string; dark: string }>>;
  spacing: Readonly<Record<string, number>>; radius: Readonly<Record<string, number>>; fontSize: Readonly<Record<string, number>>;
  shadow: Readonly<Record<string, string>>; screens: Readonly<Record<string, number>>; containers: Readonly<Record<string, number>>;
}
/** `url`: initial history URL of the in-memory navigation (hosts without a browser; deep links). */
export interface RenderOptions { links?: import('../interaction/link.js').LinkActivationService | undefined; window?: Partial<WindowData> | undefined; theme?: Partial<ThemeData> | undefined; url?: string | undefined }

/** Per-window state shared by every render root in that window. Hosts own how data, root and topLayer are produced. */
export class WindowState {
  readonly data: Signal<WindowData>;
  readonly effectiveScheme = signal<'light'|'dark'>('light');
  /** Tracked view shared by render roots on this surface. */
  view: WindowMembers;
  /** Arbitrary per-window extensions (portal layer stack, navigation snapshots) keyed by their owner module. */
  readonly slots = new Map<object, unknown>();
  /** The host's static text selection (`window.getSelection()`); hosts without one leave it undefined. */
  selection?: () => Selection | null;
  readonly navigation: () => Navigation;
  /** Browsers follow a[href] themselves. Other windows lazily own their history. */
  readonly followsLinks: boolean;
  constructor(options: RenderOptions, readonly root: () => Element, readonly topLayer: () => Element, browser?: () => Navigation) {
    this.followsLinks = browser === undefined;
    this.navigation = browser ?? memoryNavigation(options.url);
    this.data = signal({ ...defaultWindowData, ...options.window });
    this.view = new WindowView(this);
  }
  update(data: Partial<WindowData>): void {
    const current = this.data.peek();
    let changed = false;
    for (const key of trackedKeys) if (key in data && !sameValue(current[key], data[key])) changed = true;
    if (!changed) return;
    batch(() => { this.data.value = { ...current, ...data }; });
    if (data.colorScheme !== undefined && data.colorScheme !== current.colorScheme) systemSchemeListener?.(this);
  }
}
let systemSchemeListener: ((window: WindowState) => void) | undefined;
/** Internal (theme): called when a window's system color scheme changes. */
export function onSystemColorScheme(fn: (window: WindowState) => void): void { systemSchemeListener = fn; }
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  for (const key of Object.keys(left)) if (left[key] !== right[key]) return false;
  return Object.keys(left).length === Object.keys(right).length;
}
/** `window` for hosts without a browser window (native, Node, testing). Each member is tracked by itself: what reads the width does not run
 *  again when the window loses the focus. */
export class WindowView implements WindowMembers {
  private readonly innerWidthOf: ReadonlySignal<number>;
  private readonly innerHeightOf: ReadonlySignal<number>;
  private readonly devicePixelRatioOf: ReadonlySignal<number>;
  private readonly systemColorSchemeOf: ReadonlySignal<'light' | 'dark'>;
  private readonly reducedMotionOf: ReadonlySignal<boolean>;
  private readonly fontScaleOf: ReadonlySignal<number>;
  private readonly highContrastOf: ReadonlySignal<boolean>;
  private readonly maxFpsOf: ReadonlySignal<number>;
  private readonly safeAreaOf: ReadonlySignal<SafeArea>;
  private readonly keyboardOf: ReadonlySignal<KeyboardState>;
  private readonly activeOf: ReadonlySignal<boolean>;
  private readonly pointerOf: ReadonlySignal<PointerInfo>;
  constructor(private readonly state: WindowState) {
    this.innerWidthOf = computed(() => state.data.value.innerWidth);
    this.innerHeightOf = computed(() => state.data.value.innerHeight);
    this.devicePixelRatioOf = computed(() => state.data.value.devicePixelRatio);
    this.systemColorSchemeOf = computed(() => state.data.value.colorScheme);
    this.reducedMotionOf = computed(() => state.data.value.reducedMotion);
    this.fontScaleOf = computed(() => state.data.value.fontScale);
    this.highContrastOf = computed(() => state.data.value.highContrast);
    this.maxFpsOf = computed(() => state.data.value.maxFps);
    this.safeAreaOf = computed(() => state.data.value.safeArea, { equals: sameValue });
    this.keyboardOf = computed(() => state.data.value.keyboard, { equals: sameValue });
    this.activeOf = computed(() => state.data.value.active);
    this.pointerOf = computed((): PointerInfo => {
      const data = state.data.value;
      return { kind: data.primaryPointer, coarse: data.primaryPointer === 'coarse', hover: data.canHover };
    }, { equals: sameValue });
  }
  get innerWidth(): number { return this.innerWidthOf.value; }
  get innerHeight(): number { return this.innerHeightOf.value; }
  get devicePixelRatio(): number { return this.devicePixelRatioOf.value; }
  get systemColorScheme(): 'light' | 'dark' { return this.systemColorSchemeOf.value; }
  get pointer(): PointerInfo { return this.pointerOf.value; }
  get reducedMotion(): boolean { return this.reducedMotionOf.value; }
  get fontScale(): number { return this.fontScaleOf.value; }
  get highContrast(): boolean { return this.highContrastOf.value; }
  get maxFps(): number { return this.maxFpsOf.value; }
  get safeArea(): SafeArea { return this.safeAreaOf.value; }
  get keyboard(): KeyboardState { return this.keyboardOf.value; }
  get active(): boolean { return this.activeOf.value; }
  get navigation(): Navigation { return this.state.navigation(); }
  get root(): Element { return this.state.root(); }
  get topLayer(): Element { return this.state.topLayer(); }
  getSelection(): Selection | null { return this.state.selection?.() ?? null; }
}
/** One `render` call: its window, options and the host-specific renderer (kept opaque here). */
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
let eventRoot: RenderRoot | undefined;
const roots = new WeakMap<Scope, RenderRoot>();
/** The windows that are open, the oldest first: that one is the application's main window. */
const openRoots = new Set<RenderRoot>();
export function provideRoot(root: RenderRoot): void {
  const owner = Scope.current()!; root.owner = owner; roots.set(owner, root); openRoots.add(root); defer(() => { roots.delete(owner); openRoots.delete(root); });
}
/** Nearest render root on the scope tree, else the one dispatching the current event. */
export function findRoot(): RenderRoot | undefined { return scopeRoot() ?? eventRoot; }
function scopeRoot(from = Scope.current()): RenderRoot | undefined {
  for (let owner = from; owner; owner = owner.parent) { const value = roots.get(owner); if (value) return value; }
  return undefined;
}
/** Runs `fn` in a scope of `root`: the current one, or, outside its tree (an event handler), that of the whole render. What `fn` makes finds
 *  its window again whenever it runs later. */
export function inRoot<T>(root: RenderRoot, fn: () => T): T { return scopeRoot() === root || root.owner === undefined ? fn() : root.owner.run(fn); }
/** Runs `fn` in the window of the caller; after an `await`, where there is none, in the main window. undefined, and `fn` does not run, when
 *  no window is open any more. For what an app does without a component: a notification, a question, a menu. */
export function inWindow<T>(fn: () => T): T | undefined {
  const root = findRoot();
  if (root !== undefined && openRoots.has(root)) return fn();
  for (const main of openRoots) return main.event(fn);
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
/** Static getters only; each reads the window of the nearest render root (tracked). No `Window.current()`. */
export class Window {
  private constructor() {}
  static get innerWidth(): number { return currentRoot().window.view.innerWidth; }
  static get innerHeight(): number { return currentRoot().window.view.innerHeight; }
  static get devicePixelRatio(): number { return currentRoot().window.view.devicePixelRatio; }
  static get navigation(): Navigation { return currentRoot().window.view.navigation; }
  /** The system's light / dark preference; the app's effective scheme is `Theme.colorScheme`. */
  static get systemColorScheme(): 'light' | 'dark' { return currentRoot().window.view.systemColorScheme; }
  static get pointer(): PointerInfo { return currentRoot().window.view.pointer; }
  static get reducedMotion(): boolean { return currentRoot().window.view.reducedMotion; }
  static get fontScale(): number { return currentRoot().window.view.fontScale; }
  static get highContrast(): boolean { return currentRoot().window.view.highContrast; }
  static get maxFps(): number { return currentRoot().window.view.maxFps; }
  static get safeArea(): SafeArea { return currentRoot().window.view.safeArea; }
  static get keyboard(): KeyboardState { return currentRoot().window.view.keyboard; }
  static get active(): boolean { return currentRoot().window.view.active; }
  static get root(): Element { return currentRoot().window.view.root; }
  static get topLayer(): Element { return currentRoot().window.view.topLayer; }
  /** The static text selection of the nearest render root's window (null when the host has none). */
  static getSelection(): Selection | null { return currentRoot().window.view.getSelection?.() ?? null; }
}
