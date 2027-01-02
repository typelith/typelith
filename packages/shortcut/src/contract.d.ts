import type { Feed, Lease } from "@lapisui/capability-types";

export interface ShortcutOptions {
  /** Defaults to app. Global uses desktop hotkey APIs without accessibility
   * monitoring. Mobile and Web reject global with UNSUPPORTED_OPTION; macOS rejects it with NOT_IMPLEMENTED. On iOS an app shortcut
   * registers, but only a few special keys reach the program. */
  scope?: "app" | "global";
  /** Label for the native keyboard shortcut panel. */
  title?: string;
  allowInTextInput?: boolean;
}

export interface Shortcut extends Lease {
  readonly accelerator: string;
  /** Fires each time the shortcut is pressed. Ends on close or when signal aborts. */
  presses(opts?: { signal?: AbortSignal }): Feed<void>;
  /** Effective accelerators after system remapping. Ends on close or when signal aborts. */
  changes(opts?: { signal?: AbortSignal }): Feed<string>;
}

/** Web uses Ctrl, Alt, Shift, Meta and a KeyboardEvent.key joined by +.
 * Space names the space key. Browser-reserved chords may never reach the page. */
export declare function open(accelerator: string, opts?: ShortcutOptions): Promise<Shortcut>;
