// What a click on a notice does to the window of the application (Linux and Windows; Android and browsers open the application themselves).
// `@lapisui/core` is an optional dependency only so that a program without a window does not load the Lapis compiler macros (discoverMacros follows
// `dependencies` and `peerDependencies`); window-runtime itself is small and always there.
import type { UserAction } from "@lapisui/capability-types";
import { currentLifecycle, type WindowLifecycle } from "@lapisui/core/window-runtime";

/** The feeds opened with `activateWindow: false`. */
export const manual = new Set<object>();

export function clicked(actionId: string | null, userAction: UserAction): void {
  if (actionId === null && manual.size === 0) currentLifecycle()?.activate(userAction);
}

let watched: WindowLifecycle | undefined;
export function hasWindow(): boolean { return watched !== undefined; }

/** Called for every notice; from the first one on hasWindow() is true until the window closes. `closed` runs when that window has closed. */
export function watchWindow(closed: () => void): void {
  const window = currentLifecycle();
  if (!window?.mounted || window === watched) return;
  watched = window;
  window.observe(event => {
    if (event.type !== "closed" || watched !== window) return;
    watched = undefined;
    closed();
  });
}
