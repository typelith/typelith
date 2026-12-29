// Private native probes. Only this test entry links the transaction disassembler.
import { renderNativeTest as mount, type NativeProbe } from "../native/driver.js";
import { formatRecord } from "./trace.js";
import * as O from "../window/geometry.js";
export type { NativeProbe as NativeTestApp } from "../native/driver.js";
export function renderNativeTest(fn: () => import("../../types.js").Child, options: import("../../window/surface.js").NativeTestOptions = {}): NativeProbe {
  return mount(fn, options, formatRecord);
}
export { traceNodeCalls, formatRecord } from "./trace.js";
export type { TxRecord } from "../native/driver.js";
export {
  type Node, type IconId, Modifier, NodeState, firstChildOf, nextSiblingOf, parentOf, hitTest, isValid,
  kindOf, layout, nodeH, nodeW, nodeX, nodeY, styleField, styleOf, textOf, inlineRects,
  getAttribute, isDarkMode, nodeState, setDarkMode, setNodeState, nodeState2, setReducedMotion,
  iconOf, iconMaskChecksum, iconArt, screenScale, createElement, remove, setStyleValue,
} from "../native/session.js";
export { dispatch, focus, blur, activeElement, isFocusable, tabOrder } from "../input/input.js";
export { imageState, imageError, imagePixel, decodeImage, imageSize } from "../resources/image.js";
export { scrollTop, scrollLeft, scrollWidth, scrollHeight, scrollTo, scrollBy, scrollIntoView } from "../input/scroll.js";
export { ResizeObserver, type ResizeObserverEntry } from "../window/resize.js";
export { requestAnimationFrame, cancelAnimationFrame } from "../window/raf.js";
export { accessibility } from "../native/native-a11y.js";
export { getSelection } from "../input/selection.js";

/** Shape of lith.theme.ts (read at transform time): `export default { … } satisfies Theme`. */
type ByPlatform<T> = T | Partial<Record<"ios" | "android" | "macos" | "windows" | "linux" | "web" | "web-coarse" | "default", T>>;
type ThemeLength = number | `${number}${"px" | "rem" | "dpx"}`;
export type ThemeColorValue = ByPlatform<string | { light: ByPlatform<string>; dark?: ByPlatform<string> }>;
export interface Theme {
  extends?: readonly string[];
  springs?: Record<string, { visualDuration: number; bounce: number } | { stiffness: number; damping: number; mass: number }>;
  /** Color name to color (#rrggbb / rgb(…) / hsl(…)), or { light, dark } (semantic color, follows setDarkMode), or a scale ({ 50: …, 500: … }). */
  colors?: Record<string, ThemeColorValue | Record<string, ThemeColorValue>>;
  /** Spacing scale (numbers are px): p-* / m-* / gap-* / w-* / h-* … */
  spacing?: Record<string, ByPlatform<ThemeLength>>;
  /** rounded-* (numbers are px; DEFAULT is rounded). */
  radius?: number | Record<string, ByPlatform<ThemeLength>>;
  /** text-*: font size or [size, line height]; both scale with the font size unit. */
  fontSize?: Record<string, ByPlatform<ThemeLength | readonly [ThemeLength, ThemeLength]>>;
  /** Keyframes (Tailwind theme structure): name to { "from" / "to" / "50%" / "0%, 100%": { property: value } }; values are CSS strings or numbers, properties are style names or a
   *  transform string, optionally with animationTimingFunction. */
  keyframes?: Record<string, Record<string, Record<string, string | number>>>;
  /** Animations (Tailwind theme structure): animate-<name> to a CSS animation shorthand ("rise 200ms linear", "wiggle 1s ease-in-out infinite"). */
  animation?: Record<string, string>;
  /** Breakpoints (px). */
  screens?: Partial<Record<"sm" | "md" | "lg" | "xl" | "2xl", ByPlatform<number>>>;
  /** Container query sizes (px): `@<name>:` / `@max-<name>:` compare the content box width of the nearest `@container` ancestor; overrides the default 3xs…7xl or adds names. Compile-time constants. */
  containers?: Record<string, ByPlatform<number>>;
  /** Fonts bundled with the app: family name to the font imports of that family (`import inter from "./fonts/Inter.ttf"`). sans replaces the default
   *  system font (the global default), mono replaces the system monospace, other names add font-<name>. Applies to native and Web; weight and italic match by CSS rules. */
  fonts?: Record<string, string | readonly string[]>;
}

/** Current top-left of a node in the window (layout plus scroll positions; anchored overlays follow their anchor, as in hit testing). */
export function screenX(node: number): number {
  return O.screenPos(node, 0);
}
export function screenY(node: number): number {
  return O.screenPos(node, 1);
}

import { getNativeSession } from '../native/native.js';
import { slotOf } from '../protocol/segments.js';
export function elementOf(node: number): import('../../dom/dom-types.js').Element {
  const element = getNativeSession().elementsBySlot[slotOf(node)];
  if (!element || element.node !== node) throw new Error('Expected a live element ref');
  return element;
}
