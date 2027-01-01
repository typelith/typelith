import type { Feed, Lease, UserAction } from "@lapisui/capability-types";

/** Logical screen coordinates, also used by tray anchors. */
export interface ScreenRect { x: number; y: number; width: number; height: number }

export interface CloseRequest {
  readonly type: "close-requested";
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}
export type WindowEvent = CloseRequest | { type: "focus" | "blur" | "resize" | "closed" };
/** Each native window owns its session and surface, sharing the process isolate.
 * On Web, close releases the handle and closes only popups opened by this API. */
export interface AppWindow extends Lease {
  /** On macOS a surface mounted in another application's window cannot change its title (NOT_IMPLEMENTED). */
  setTitle(title: string): Promise<void>;
  /** Brings the window to the front, restored if it is minimized. A program may do this only because the user acted: pass the `userAction` of
   * the event, for example of an interaction from @lapisui/notifications. Without one the window only asks for attention (a mark in the task
   * bar or a bounce in the Dock). It does the same when macOS declines activation, Wayland has no token or Windows keeps another app in front.
   * X11 does not check: there any `after`, also an empty one, takes the keyboard from the application the user is in. Never make one up.
   * Resolves once the desktop was asked; a `focus` event says that it agreed. UNSUPPORTED_OS on Android, where only the user opens an
   * application (a click on a notice does), and on Wayland desktops without xdg-activation. NOT_IMPLEMENTED on iOS. A browser cannot ask for attention:
   * UNSUPPORTED_OPTION without a user action. */
  activate(after?: UserAction): Promise<void>;
  /** Lets the app draw the title bar itself: the content then reaches the top edge of the window, and the app shows the buttons and
   * calls the methods below. The edges still resize the window. Call it right after `render()`, before the first frame, so that
   * the desktop's bar is not seen. Linux on Wayland; UNSUPPORTED_OS elsewhere, where the desktop's bar stays: keep it then. */
  setTitleBar(by: "system" | "app"): Promise<void>;
  /** The pointer that is held down moves the window from here on. Call it from a pointer event; the element gets `pointercancel`. */
  beginMove(): Promise<void>;
  minimize(): Promise<void>;
  /** To the whole screen, or back to the size from before. */
  toggleMaximize(): Promise<void>;
  /** The desktop's menu of the window, where the pointer is. For a press of the right button on the title bar. */
  showMenu(): Promise<void>;
  /** Observational. Async iteration runs after the cancellation deadline. */
  events(): Feed<WindowEvent>;
  /** Call preventDefault synchronously, then close() explicitly if an async
   * confirmation succeeds. Returns an unsubscribe function. Web beforeunload
   * can only request the browser's own prompt, may require prior interaction,
   * and cannot await a dialog or guarantee delivery on mobile. */
  onCloseRequested(handler: (request: CloseRequest) => void): () => void;
  setCaptureProtection(enabled: boolean): Promise<"enforced" | "limited" | "unsupported">;
}

/** The window the program renders into. Throws SYSTEM_POLICY while there is none: before `render()` and after it closed. */
export declare function currentWindow(): AppWindow;
