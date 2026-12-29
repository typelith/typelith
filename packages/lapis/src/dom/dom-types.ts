/** Structural DOM subset shared by all host implementations. */

export interface DOMRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly top: number; readonly right: number; readonly bottom: number; readonly left: number; toJSON(): unknown }
export interface Element {
  /** DOM FocusOptions: `preventScroll` keeps the scroll position (otherwise the element scrolls into view, nearest); `focusVisible`
   *  forces the focus-visible state (and the default focus ring) on or off instead of the last-input heuristic. */
  focus(options?: { preventScroll?: boolean; focusVisible?: boolean }): void;
  blur(): void;
  getBoundingClientRect(): DOMRect;
  /** An inline span's per-line rects (one rect for other elements). */
  getClientRects?(): DOMRect[];
  scrollTo(options?: { left?: number; top?: number; behavior?: 'auto' | 'instant' | 'smooth' }): void;
  scrollTo(x: number, y: number): void;
  scrollIntoView(arg?: boolean | { behavior?: 'auto' | 'instant' | 'smooth'; block?: 'start' | 'center' | 'end' | 'nearest'; inline?: 'start' | 'center' | 'end' | 'nearest' }): void;
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
  hasPointerCapture(pointerId: number): boolean;
  /** Listeners outside JSX (dismiss on outside press, focus traps). Native and testing ignore capture. */
  addEventListener(type: string, listener: (event: Event) => void, options?: boolean | { capture?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, listener: (event: Event) => void, options?: boolean | { capture?: boolean }): void;
  contains(other: Element | null): boolean;
}
export interface ViewElement extends Element {}
export interface TextElement extends Element {}
export interface ButtonElement extends Element {}
export interface ImageElement extends Element {}
export interface IconElement extends Element {}
/** `<Path>`. */
export interface PathElement extends Element {}
export interface InputElement extends Element {
  value: string; selectionStart: number | null; selectionEnd: number | null;
  /** Uncontrolled initial value. */
  defaultValue: string;
  readonly selectionDirection: 'forward' | 'backward' | 'none' | null;
  setSelectionRange(start: number, end: number, direction?: 'forward' | 'backward' | 'none'): void;
  select(): void;
  setRangeText(text: string, start?: number, end?: number, mode?: 'select' | 'start' | 'end' | 'preserve'): void;
}
export interface TextAreaElement extends InputElement {}
export interface ScrollElement extends Element { readonly scrollTop: number; readonly scrollLeft: number }
export type ListAlign = 'start' | 'center' | 'end' | 'nearest';
export interface VirtualListElement extends ScrollElement {
  scrollToIndex(index: number, options?: { align?: ListAlign }): void;
  scrollToKey(key: unknown, options?: { align?: ListAlign }): void;
}
export type PointerType = 'mouse' | 'pen' | 'touch';
export type WheelPhase = 'none' | 'begin' | 'update' | 'end' | 'momentum' | 'cancel';
/**
 * `T`: the element a handler is attached to (`currentTarget`, non-null while the event is dispatched to it). Element props type
 * their handlers with their own element, so no handler casts `currentTarget`; a standalone `(e: InputEvent) => …` serves <Input>
 * and <TextArea>. Defaults: `Element`, `InputElement` for input / composition events. The bare `Event` stays
 * `Event<Element | null>`: it is the hosts' event objects and the raw listener type of their dispatchers (currentTarget is
 * cleared after the dispatch); a handler of a plain event names its element (`onChange: (e: Event<InputElement>) => …`).
 */
export interface Event<T extends Element | null = Element | null> { readonly timeStamp: number; readonly type: string; readonly target: Element | null; readonly currentTarget: T; readonly bubbles: boolean; readonly cancelable: boolean; readonly defaultPrevented: boolean; preventDefault(): void; stopPropagation(): void; stopImmediatePropagation(): void }
export interface MouseEvent<T extends Element | null = Element> extends Event<T> { readonly detail: number; readonly clientX: number; readonly clientY: number; readonly offsetX: number; readonly offsetY: number; readonly button: number; readonly buttons: number; readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean }
export interface PointerEvent<T extends Element | null = Element> extends MouseEvent<T> { readonly pointerId: number; readonly pointerType: PointerType; readonly isPrimary: boolean; readonly pressure: number; readonly width: number; readonly height: number }
export interface KeyboardEvent<T extends Element | null = Element> extends Event<T> { readonly isComposing: boolean; readonly key: string; readonly code: string; readonly repeat: boolean; readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean }
/** A text range without node references (offsets in the field's value). */
export interface StaticRange { readonly startOffset: number; readonly endOffset: number; readonly collapsed: boolean }
/** beforeinput / input. Native notifications of an already committed platform edit are not cancelable. */
export interface InputEvent<T extends Element | null = InputElement> extends Event<T> { readonly data: string | null; readonly inputType: string; readonly isComposing: boolean; getTargetRanges(): readonly StaticRange[] }
export interface CompositionEvent<T extends Element | null = InputElement> extends Event<T> { readonly data: string }
export interface ClipboardEvent<T extends Element | null = Element> extends Event<T> { readonly clipboardData: { getData(type: string): string; setData(type: string, data: string): void } | null }
export interface FocusEvent<T extends Element | null = Element> extends Event<T> { readonly relatedTarget: Element | null }
export interface WheelEvent<T extends Element | null = Element> extends MouseEvent<T> { readonly deltaX: number; readonly deltaY: number; readonly deltaZ: number; readonly deltaMode: number; readonly precise: boolean; readonly phase: WheelPhase }
export interface PointerInfo { readonly kind: 'fine' | 'coarse' | 'none'; readonly coarse: boolean; readonly hover: boolean }
export interface SafeArea { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number }
/** The target overlap in logical points. Presentation samples the transition independently of TS layout. */
export interface KeyboardState {
  readonly height: number; readonly visible: boolean;
  readonly durationMs?: number; readonly curve?: number; readonly animating?: boolean;
}
/** DOM `Window` subset (standard members first) plus Lapis members. Every read is tracked. */
export interface Window {
  readonly innerWidth: number; readonly innerHeight: number; readonly devicePixelRatio: number;
  readonly navigation: Navigation;
  /** The system's light / dark preference (the app's effective scheme is `Theme.colorScheme`). */
  readonly systemColorScheme: 'light' | 'dark'; readonly reducedMotion: boolean; readonly fontScale: number;
  /** The primary pointer (CSS `pointer` / `hover` media features). */
  readonly pointer: PointerInfo;
  readonly highContrast: boolean; readonly maxFps: number;
  readonly safeArea: SafeArea; readonly keyboard: KeyboardState; readonly active: boolean;
  readonly root: Element; readonly topLayer: Element;
  /** The static text selection (a DOM Selection subset; native hosts: null without one). */
  getSelection?(): Selection | null;
}
/** DOM `Selection` subset. Nodes are elements (a text run is its element plus an offset in that element's paragraph). */
export interface Selection {
  readonly anchorNode: Element | null; readonly anchorOffset: number; readonly focusNode: Element | null; readonly focusOffset: number;
  readonly isCollapsed: boolean; readonly rangeCount: number;
  toString(): string; removeAllRanges(): void; selectAllChildren(node: Element): void;
  collapse(node: Element | null, offset?: number): void; extend(node: Element, offset?: number): void;
}
/** Navigation API subset (same member names and shapes as the Web platform). */
export type NavigationType = 'push' | 'replace' | 'reload' | 'traverse';
export interface AbortSignal { readonly aborted: boolean; readonly reason: unknown; addEventListener(type: 'abort', listener: () => void): void; removeEventListener(type: 'abort', listener: () => void): void }
export interface NavigationHistoryEntry { readonly key: string; readonly id: string; readonly url: string | null; readonly index: number; readonly sameDocument: boolean; getState(): unknown }
export interface NavigationDestination { readonly url: string; readonly key: string | null; readonly id: string | null; readonly index: number; readonly sameDocument: boolean; getState(): unknown }
export interface NavigationResult { readonly committed: Promise<NavigationHistoryEntry>; readonly finished: Promise<NavigationHistoryEntry> }
export interface NavigationOptions { info?: unknown }
export interface NavigationNavigateOptions extends NavigationOptions { state?: unknown; history?: 'auto' | 'push' | 'replace' }
export interface NavigationInterceptOptions { handler?: () => Promise<void> }
export interface NavigateEvent {
  readonly type: string; readonly cancelable: boolean; readonly defaultPrevented: boolean; preventDefault(): void;
  readonly navigationType: NavigationType; readonly destination: NavigationDestination; readonly canIntercept: boolean;
  readonly signal: AbortSignal; readonly info: unknown; intercept(options?: NavigationInterceptOptions): void;
}
export interface NavigationCurrentEntryChangeEvent { readonly type: string; readonly navigationType: NavigationType | null; readonly from: NavigationHistoryEntry }
export interface NavigationErrorEvent { readonly type: string; readonly error: unknown }
export interface NavigationEventMap { navigate: NavigateEvent; currententrychange: NavigationCurrentEntryChangeEvent; navigatesuccess: { readonly type: string }; navigateerror: NavigationErrorEvent }
export interface Navigation {
  readonly currentEntry: NavigationHistoryEntry | null; readonly canGoBack: boolean; readonly canGoForward: boolean;
  entries(): NavigationHistoryEntry[];
  navigate(url: string, options?: NavigationNavigateOptions): NavigationResult;
  back(options?: NavigationOptions): NavigationResult; forward(options?: NavigationOptions): NavigationResult;
  traverseTo(key: string, options?: NavigationOptions): NavigationResult;
  addEventListener<K extends keyof NavigationEventMap>(type: K, listener: (event: NavigationEventMap[K]) => void): void;
  removeEventListener<K extends keyof NavigationEventMap>(type: K, listener: (event: NavigationEventMap[K]) => void): void;
}
