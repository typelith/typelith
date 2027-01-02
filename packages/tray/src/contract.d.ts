import type { Feed, Lease, ScreenRect, Source } from "@lapisui/capability-types";
export type { ScreenRect };

export interface TrayMenuItem {
  id: string;
  title: string;
  enabled?: boolean;
  checked?: boolean;
}
export interface TrayOptions {
  icon: Source;
  iconAsTemplate?: boolean;
  title?: string;
  tooltip?: string;
  menu?: readonly TrayMenuItem[];
  menuOnLeftClick?: boolean;
}

export type TrayEvent =
  /** Wayland cannot supply global coordinates. */
  | { type: "click" | "double-click"; button: "left" | "right" | "middle"; bounds: ScreenRect | null }
  | { type: "menu-item"; id: string };

export interface Tray extends Lease {
  /** Changes what `options` names and keeps the rest; `menu: []` takes the menu away. A rejected call changes nothing. */
  update(options: Partial<TrayOptions>): Promise<void>;
  events(opts?: { signal?: AbortSignal }): Feed<TrayEvent>;
}

/** Windows and Linux. macOS rejects with NOT_IMPLEMENTED; mobile and Web reject with UNSUPPORTED_OS. On Linux the desktop may have no tray host (yet): the
 *  icon appears when one starts, so keep a way to reach the program without it. */
export declare function open(options: TrayOptions): Promise<Tray>;
