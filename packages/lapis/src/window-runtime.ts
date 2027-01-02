// Narrow, non-user-facing entry for capability packages' native hosts: exposes the active Window, its close AbortSignal
// and native platform handle, plus window-level key events, without loading the compositor or DOM adapter. Not part of the public Lapis API.
export { activeWindow, windowClosing, nativeWindow } from './window/owner.js';
export type { ActiveWindow, CloseRequest, UserAction } from './window/owner.js';
export { currentWindowKeys, subscribeWindowKeys } from './host/input/window-keys.js';
export type { WindowKeyEvent, WindowKeyListener, WindowKeys } from './host/input/window-keys.js';
