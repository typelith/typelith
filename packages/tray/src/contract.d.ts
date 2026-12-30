import type { Feed, Lease, Source } from "@lapisui/capability-types";
import type { ScreenRect } from "@lapisui/window";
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

export interface TrayHandle extends Lease {
  /** Changes what `options` names and keeps the rest; `menu: []` takes the menu away. A rejected call changes nothing. */
  update(options: Partial<TrayOptions>): Promise<void>;
  /** `update({ title })`. */
  setTitle(title: string): Promise<void>;
  events(): Feed<TrayEvent>;
}

/** Windows and Linux. macOS rejects with NOT_IMPLEMENTED; mobile and Web reject with UNSUPPORTED_OS. On Linux the desktop may have no tray host (yet): the
 *  icon appears when one starts, so keep a way to reach the program without it. */
export declare function createTray(options: TrayOptions): Promise<TrayHandle>;
