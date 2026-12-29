import type { App } from '../runtime/runtime.js';
import type { RenderOptions } from './window.js';
import type { Child } from '../types.js';
import type { Element, DOMRect } from '../dom/dom-types.js';
import type { PresentedState } from '../host/protocol/presented.js';

export interface WindowOptions extends RenderOptions {
  width?: number;
  height?: number;
  clearColor?: number;
  cacheDir?: string;
}
export interface NativeTestOptions extends WindowOptions {
  checksum?: boolean;
  /** Frame pacing. The default 'step' is deterministic; 'vsync' paces the same test by the display (windowed hardware acceptance). */
  mode?: 'step' | 'vsync';
}
export type SceneFactory = (id: number) => () => Child;

/** The window owns the vsync pump. nextFrame observes it without scheduling a second frame. */
export interface WindowApp extends App {
  readonly closed: Promise<void>;
  close(): void;
  nextFrame(): Promise<void>;
  capture(path: string): void;
}

/** Headless IME driver: simulates the platform's marked text sequence; delta batches are delivered after each call (dispatching composition* / beforeinput / input). */
export interface ImeDriver {
  /** setMarkedText: replaces the composition with text, selection [selStart, selEnd) inside it (at the end by default); replStart / replEnd is a document range to replace (none by default). */
  compose(text: string, selStart?: number, selEnd?: number, replStart?: number, replEnd?: number): ImeDriver;
  /** insertText: commits if composing (replaces the whole composition); else inserts (replStart / replEnd: replacement range of long-press accents or the emoji panel). */
  commit(text: string, replStart?: number, replEnd?: number): ImeDriver;
  /** unmarkText: commits the composition as it is. */
  unmark(): ImeDriver;
  /** Cancels composition (Esc): restores the text from before composing. */
  cancel(): ImeDriver;
  /** System edit commands (macOS selector names: selectAll:, copy:, cut:, paste:, undo:, redo:, moveWordLeft: …). */
  command(selector: string): ImeDriver;
  /** Delay in frames in both directions: T0 to T1 delta batches, T1 to T0 rewrites and selections (creates version conflicts). */
  latency(toTs: number, toPlatform: number): void;
  /** Whether messages are still undelivered (advance frames until false to settle). */
  busy(): boolean;
  /** In-process fake clipboard. */
  clipboard(): string;
  setClipboard(text: string): void;
}

export interface NativeTestApp extends App {
  /** Stable scene root for native host probes, even when the mounted child refreshes. */
  readonly root: number;
  /** Completed frames, including those driven by advance(). */
  readonly frames: number;
  readonly ime: ImeDriver;
  frame(dtMs?: number): void;
  frameAsync(dtMs?: number): Promise<void>;
  advance(ms: number): void;
  setViewport(width: number, height: number): void;
  bounds(element: Element): DOMRect;
  presented(element: Element): PresentedState | null;
  hitTest(x: number, y: number): Element | null;
  hits(element: Element, x: number, y: number): boolean;
  move(x: number, y: number): void;
  pointerDown(x: number, y: number, button?: number): void;
  pointerUp(x?: number, y?: number, button?: number): void;
  click(x: number, y: number): void;
  wheel(dx: number, dy: number, phase?: number): void;
  press(key: string, mods?: number): void;
  type(text: string): void;
  capture(path: string): void;
  checksum(): number;
  /** Headless AccessKit mirror. Enable before the first frame. */
  enableAccessibility(): void;
  platformTree(geometry?: boolean): string;
  perform(element: Element, action: import('../a11y/actions.js').A11yAction, data?: import('../a11y/actions.js').A11yActionData): boolean;
}
