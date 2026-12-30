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

export interface ShortcutRegistration extends Lease {
  readonly effectiveAccelerator: string;
  /** Effective accelerators after system remapping. Ends on unregister. */
  changes(): Feed<string>;
}

/** Web uses Ctrl, Alt, Shift, Meta and a KeyboardEvent.key joined by +.
 * Space names the space key. Browser-reserved chords may never reach the page. */
export declare function registerShortcut(
  accelerator: string, handler: () => void, options?: ShortcutOptions,
): Promise<ShortcutRegistration>;
