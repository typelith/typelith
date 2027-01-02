/** Lapis `Window` class: instances represent open or mounted surfaces, and static members open windows or read `Window.current`. */
import { computed, type ReadonlySignal } from '../signals/index.js';
import type { Child } from '../types.js';
import type { Element, KeyboardState, Navigation, PointerInfo, SafeArea, Selection, Window as WindowMembers } from '../dom/dom-types.js';
import type { WindowOptions } from './surface.js';
import {
  addCloseGuard, controlOf as rawControlOf, controls, finishWindow, getMainWindow, getRetainedView, makeControl,
  openWindows, PlatformError, registerWindowFactories, setMainWindow, setRetainedView,
  type CloseRequest, type UserAction, type WindowStateKind,
} from './owner.js';
import {
  currentRoot, installStateWindowFactory, parseWindowUrl, sameWindowValue, unmountedElement, WindowState,
  type RenderOptions, type TitleBarArea, type WindowData,
} from './window.js';
import { canOpenHostWindow, openHostWindow } from '#host';

const controlOf = (win: Window) => rawControlOf<WindowState>(win);
const VALID_STATES = new Set<WindowStateKind>(['normal', 'maximized', 'minimized', 'fullscreen']);

let allowConstruct = false;
let registered = false;

/**
 * A window of the application. Static members open windows, inspect open windows, or read the window of the nearest render root (`Window.current`).
 * Each tracked property (`innerWidth`, `state`, `active`, `safeArea`, `keyboard`, …) has its own signal so readers of one do not re-run when another changes.
 */
export class Window implements WindowMembers {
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
  private readonly stateOf: ReadonlySignal<WindowStateKind>;
  private readonly titleBarAreaOf: ReadonlySignal<TitleBarArea>;
  private readonly pointerOf: ReadonlySignal<PointerInfo>;

  private constructor(existingState?: WindowState, initialTitle = '', alreadyOpen = false, options: RenderOptions = {}) {
    if (!allowConstruct) throw new TypeError('Use Window.open() to create a Window');
    const state = existingState ?? new WindowState(options, unmountedElement, unmountedElement, undefined, this);
    controls.set(this, makeControl(state, initialTitle, alreadyOpen));
    this.innerWidthOf = computed(() => state.data.value.innerWidth);
    this.innerHeightOf = computed(() => state.data.value.innerHeight);
    this.devicePixelRatioOf = computed(() => state.data.value.devicePixelRatio);
    this.systemColorSchemeOf = computed(() => state.data.value.colorScheme);
    this.reducedMotionOf = computed(() => state.data.value.reducedMotion);
    this.fontScaleOf = computed(() => state.data.value.fontScale);
    this.highContrastOf = computed(() => state.data.value.highContrast);
    this.maxFpsOf = computed(() => state.data.value.maxFps);
    this.safeAreaOf = computed(() => state.data.value.safeArea, { equals: sameWindowValue });
    this.keyboardOf = computed(() => state.data.value.keyboard, { equals: sameWindowValue });
    this.activeOf = computed(() => state.data.value.active);
    this.stateOf = computed(() => state.data.value.state);
    this.titleBarAreaOf = computed(() => state.data.value.titleBarArea, { equals: sameWindowValue });
    this.pointerOf = computed((): PointerInfo => {
      const data = state.data.value;
      return { kind: data.primaryPointer, coarse: data.primaryPointer === 'coarse', hover: data.canHover };
    }, { equals: sameWindowValue });
  }

  /** Opens a window running `view` (the first window opened with a view while `Window.main` is `null` becomes `Window.main`), or opens a secondary window reusing the main window's view. */
  static open(view: (win: Window) => Child, options?: WindowOptions): Window;
  static open(options?: WindowOptions): Window;
  static open(viewOrOptions?: ((win: Window) => Child) | WindowOptions, maybeOptions?: WindowOptions): Window {
    ensureWindowRegistered();
    let explicitView: boolean;
    let view: (win: Window) => Child;
    let options: WindowOptions;
    if (typeof viewOrOptions === 'function') {
      explicitView = true;
      view = viewOrOptions;
      options = maybeOptions ?? {};
    } else {
      if (viewOrOptions !== undefined && (typeof viewOrOptions !== 'object' || viewOrOptions === null || Array.isArray(viewOrOptions))) {
        throw new TypeError('Window.open expected a view function or WindowOptions');
      }
      const retained = getRetainedView<Window, Child>();
      if (retained === undefined) {
        throw new TypeError('Window.open requires a view when no main window has been opened');
      }
      explicitView = false;
      view = retained;
      options = viewOrOptions ?? {};
    }
    const win = Window.createOpen(options);
    openWindows.push(win);
    if (explicitView && getMainWindow() === null) {
      setMainWindow(win);
      setRetainedView(view);
    }
    openHostWindow(win, view, options, explicitView);
    return win;
  }

  static get main(): Window | null { return getMainWindow<Window>(); }
  static get current(): Window { return currentRoot().window.view; }
  static get all(): readonly Window[] { return openWindows.slice() as Window[]; }
  static get canOpen(): boolean {
    ensureWindowRegistered();
    return canOpenHostWindow();
  }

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
  static get state(): WindowStateKind { return currentRoot().window.view.state; }
  static get titleBarArea(): TitleBarArea { return currentRoot().window.view.titleBarArea; }
  static get root(): Element { return currentRoot().window.view.root; }
  static get topLayer(): Element { return currentRoot().window.view.topLayer; }
  /** The static text selection of the nearest render root's window (null when the host has none). */
  static getSelection(): Selection | null { return currentRoot().window.view.getSelection(); }

  get opened(): Promise<void> {
    const ctl = controlOf(this);
    ctl.openedObserved = true;
    return ctl.openedPromise;
  }
  get closed(): Promise<void> { return controlOf(this).closedPromise; }

  get url(): URL {
    const ctl = controlOf(this);
    return ctl.driver?.getUrl?.() ?? parseWindowUrl(ctl.state.currentUrl());
  }

  get title(): string {
    const ctl = controlOf(this);
    if (!ctl.ended && ctl.driver?.getTitle) {
      ctl.titleCache = ctl.driver.getTitle();
    }
    return ctl.titleCache;
  }
  set title(value: string) {
    const ctl = controlOf(this);
    if (ctl.ended) throw new PlatformError('SYSTEM_POLICY', 'window is closed');
    if (!ctl.driver?.setTitle) throw new PlatformError('NOT_IMPLEMENTED');
    ctl.driver.setTitle(value);
    ctl.titleCache = value;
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
  get state(): WindowStateKind { return this.stateOf.value; }
  get titleBarArea(): TitleBarArea { return this.titleBarAreaOf.value; }
  get navigation(): Navigation { return controlOf(this).state.navigation(); }
  get root(): Element { return controlOf(this).state.root(); }
  get topLayer(): Element { return controlOf(this).state.topLayer(); }
  getSelection(): Selection | null { return controlOf(this).state.selection?.() ?? null; }

  close(): void {
    const ctl = controlOf(this);
    if (ctl.ended) return;
    const driver = ctl.driver;
    if (driver) driver.close();
    else finishWindow(this);
  }

  async setState(state: WindowStateKind): Promise<void> {
    if (!VALID_STATES.has(state)) throw new PlatformError('UNSUPPORTED_OPTION');
    const ctl = controlOf(this);
    if (ctl.ended) throw new PlatformError('SYSTEM_POLICY', 'window is closed');
    if (!ctl.driver?.setState) throw new PlatformError('NOT_IMPLEMENTED');
    await ctl.driver.setState(state);
  }

  async resize(width: number, height: number): Promise<void> {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new PlatformError('UNSUPPORTED_OPTION');
    }
    const ctl = controlOf(this);
    if (ctl.ended) throw new PlatformError('SYSTEM_POLICY', 'window is closed');
    if (!ctl.driver?.resize) throw new PlatformError('NOT_IMPLEMENTED');
    await ctl.driver.resize(width, height);
  }

  async activate(after?: UserAction): Promise<void> {
    const ctl = controlOf(this);
    if (ctl.ended) throw new PlatformError('SYSTEM_POLICY', 'window is closed');
    if (!ctl.driver?.activate) throw new PlatformError('UNSUPPORTED_OS');
    await ctl.driver.activate(after);
  }

  onClose(handler: (e: CloseRequest) => void): () => void {
    return addCloseGuard(this, handler);
  }

  async protectFromCapture(on: boolean): Promise<'enforced' | 'limited'> {
    const ctl = controlOf(this);
    if (ctl.ended) throw new PlatformError('SYSTEM_POLICY', 'window is closed');
    if (!ctl.driver?.protectFromCapture) throw new PlatformError('UNSUPPORTED_OS');
    return ctl.driver.protectFromCapture(on);
  }

  async beginMove(): Promise<void> {
    const ctl = controlOf(this);
    if (ctl.ended) throw new PlatformError('SYSTEM_POLICY', 'window is closed');
    if (!ctl.driver?.beginMove) throw new PlatformError('UNSUPPORTED_OS', 'the title bar of this window is the desktop\'s');
    await ctl.driver.beginMove();
  }

  async showMenu(): Promise<void> {
    const ctl = controlOf(this);
    if (ctl.ended) throw new PlatformError('SYSTEM_POLICY', 'window is closed');
    if (!ctl.driver?.showMenu) throw new PlatformError('UNSUPPORTED_OS', 'the title bar of this window is the desktop\'s');
    await ctl.driver.showMenu();
  }

  private static createOpen(options: WindowOptions): Window {
    const windowInit: Partial<WindowData> = {
      ...(options.width !== undefined && Number.isFinite(options.width) && options.width > 0 ? { innerWidth: options.width } : {}),
      ...(options.height !== undefined && Number.isFinite(options.height) && options.height > 0 ? { innerHeight: options.height } : {}),
      ...options.window,
    };
    allowConstruct = true;
    try {
      return new Window(undefined, options.title ?? '', false, { ...options, window: windowInit });
    } finally {
      allowConstruct = false;
    }
  }

  private static createState(state: WindowState, options?: WindowOptions): Window {
    allowConstruct = true;
    try {
      return new Window(state, options?.title ?? '', true);
    } finally {
      allowConstruct = false;
    }
  }

  /** @internal */
  static install(): void {
    if (registered) return;
    registered = true;
    installStateWindowFactory((state, options) => Window.createState(state, options));
    registerWindowFactories(
      options => Window.createOpen(options as WindowOptions),
      (options = {}) => new WindowState(options as RenderOptions).view,
    );
  }
}

export function ensureWindowRegistered(): void {
  Window.install();
}

ensureWindowRegistered();
