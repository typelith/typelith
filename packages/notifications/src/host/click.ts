// What a click on a notice does to the window of the application (Linux and Windows; Android and browsers open the application themselves).
import type { UserAction } from "@lapisui/capability-types";
import { activeWindow, windowClosing, type ActiveWindow } from "#window-runtime";

/** The feeds opened with `activateWindow: false`. */
export const manual = new Set<object>();

export function clicked(actionId: string | null, userAction: UserAction): void {
  if (actionId === null && manual.size === 0) void activeWindow()?.activate(userAction).catch(() => {});
}

let watched: ActiveWindow | undefined;
export function hasWindow(): boolean { return watched !== undefined; }

/** Called for every notice; from the first one on hasWindow() is true until the window closes. `closed` runs when that window has closed. */
export function watchWindow(closed: () => void): void {
  const window = activeWindow();
  const closing = window ? windowClosing(window) : undefined;
  if (!window || !closing || closing.aborted || window === watched) return;
  watched = window;
  closing.addEventListener("abort", () => {
    if (watched !== window) return;
    watched = undefined;
    closed();
  }, { once: true });
}
