// Narrow, non-user-facing entry for @lapisui/window and @lapisui/shortcut's native hosts: lapis owns window lifecycle
// and window-level key events, and this exposes only the read/subscribe side capability packages need. Not part of the public Lapis API.
export { currentLifecycle } from './host/window/window-lifecycle.js';
export type { WindowLifecycle, CloseRequest, LifecycleEvent, UserAction } from './host/window/window-lifecycle.js';
export { currentWindowKeys, subscribeWindowKeys } from './host/input/window-keys.js';
export type { WindowKeyEvent, WindowKeyListener, WindowKeys } from './host/input/window-keys.js';
