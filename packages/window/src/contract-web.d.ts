import type { AppWindow } from "./contract.d.ts";

export type WindowKind = "normal";
export interface WindowOptions {
  /** Same-origin HTTP(S) routes only. */
  route?: string;
  width?: number;
  height?: number;
  title?: string;
  kind?: WindowKind;
}

/** Opens a browser popup. Other platforms reject with UNSUPPORTED_OS. */
export declare function openWindow(options?: WindowOptions): Promise<AppWindow>;
