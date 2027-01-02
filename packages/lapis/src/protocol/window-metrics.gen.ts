// AUTO-GENERATED from tools/wire/sab-schemas.ts (WindowMetrics, lith::sab). DO NOT EDIT.
// Regenerate: node tools/gen.mjs --only sab

import { SabSeqlockReader } from "../sab-wire.gen.js";

export const WINDOW_METRICS_VERSION = 0x0001e791;
export const WINDOW_METRICS_BYTES = 152;

export interface WindowMetrics {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  maxFps: number;
  safeAreaTop: number;
  safeAreaRight: number;
  safeAreaBottom: number;
  safeAreaLeft: number;
  keyboardHeight: number;
  keyboardDurationMs: number;
  keyboardCurve: number;
  fontScale: number;
  dark: boolean;
  highContrast: boolean;
  reducedMotion: boolean;
  active: boolean;
  primaryPointer: number;
  canHover: boolean;
  state: number;
  titleBarLeft: number;
  titleBarHeight: number;
}

/** Reads the WindowMetrics seqlock page Rust publishes (lith::sab mirror). */
export class WindowMetricsReader {
  readonly #seqlock: SabSeqlockReader;
  constructor(buffer: SharedArrayBuffer, base: number = 0) {
    this.#seqlock = new SabSeqlockReader(buffer, base, 38, WINDOW_METRICS_VERSION, "WindowMetrics");
  }
  /** One whole publication into `out`; false when all 8 attempts overlapped a write. */
  read(out: WindowMetrics): boolean {
    return this.#seqlock.read((w, version) => {
      const innerWidth = this.#seqlock.loadF64(w, 2);
      const innerHeight = this.#seqlock.loadF64(w, 4);
      const devicePixelRatio = this.#seqlock.loadF64(w, 6);
      const maxFps = this.#seqlock.loadF64(w, 8);
      const safeAreaTop = this.#seqlock.loadF64(w, 10);
      const safeAreaRight = this.#seqlock.loadF64(w, 12);
      const safeAreaBottom = this.#seqlock.loadF64(w, 14);
      const safeAreaLeft = this.#seqlock.loadF64(w, 16);
      const keyboardHeight = this.#seqlock.loadF64(w, 18);
      const keyboardDurationMs = this.#seqlock.loadF64(w, 20);
      const keyboardCurve = this.#seqlock.loadF64(w, 22);
      const fontScale = this.#seqlock.loadF64(w, 24);
      const dark = this.#seqlock.loadBool(w, 26);
      const highContrast = this.#seqlock.loadBool(w, 27);
      const reducedMotion = this.#seqlock.loadBool(w, 28);
      const active = this.#seqlock.loadBool(w, 29);
      const primaryPointer = this.#seqlock.loadU32(w, 30);
      const canHover = this.#seqlock.loadBool(w, 31);
      const state = this.#seqlock.loadU32(w, 32);
      const titleBarLeft = this.#seqlock.loadF64(w, 33);
      const titleBarHeight = this.#seqlock.loadF64(w, 35);
      if (!this.#seqlock.stable(version)) return false;
      out.innerWidth = innerWidth;
      out.innerHeight = innerHeight;
      out.devicePixelRatio = devicePixelRatio;
      out.maxFps = maxFps;
      out.safeAreaTop = safeAreaTop;
      out.safeAreaRight = safeAreaRight;
      out.safeAreaBottom = safeAreaBottom;
      out.safeAreaLeft = safeAreaLeft;
      out.keyboardHeight = keyboardHeight;
      out.keyboardDurationMs = keyboardDurationMs;
      out.keyboardCurve = keyboardCurve;
      out.fontScale = fontScale;
      out.dark = dark;
      out.highContrast = highContrast;
      out.reducedMotion = reducedMotion;
      out.active = active;
      out.primaryPointer = primaryPointer;
      out.canHover = canHover;
      out.state = state;
      out.titleBarLeft = titleBarLeft;
      out.titleBarHeight = titleBarHeight;
      return true;
    });
  }
}
