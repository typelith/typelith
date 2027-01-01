// The buttons of a notice, on every platform.
import { PlatformError } from "@lapisui/capability-types";
import type { Notice } from "../contract.d.ts";

/** Escape both system actions and the escape character itself, so every button keeps a distinct key. */
export function buttonKey(id: string, reserved: readonly string[]): string {
  return reserved.includes(id) || id.startsWith(":") ? ":" + id : id;
}

export function buttonId(key: string): string {
  return key.startsWith(":") ? key.slice(1) : key;
}

export function checkNotice(notice: Notice, canRequireAuthentication = true): NonNullable<Notice["actions"]> {
  if (notice.id === "") throw new PlatformError("UNSUPPORTED_OPTION", "a notice has an id");
  if (typeof notice.progress === "number" && !(notice.progress >= 0 && notice.progress <= 1)) throw new PlatformError("UNSUPPORTED_OPTION", "progress is 0 to 1");
  for (const a of notice.actions ?? []) {
    if (a.id === "" || a.title === "") throw new PlatformError("UNSUPPORTED_OPTION", "a notification action needs an id and title");
  }
  return shownActions(notice, canRequireAuthentication);
}

/** The buttons to show: one that needs an unlocked device is left out where the platform cannot keep that promise. */
export function shownActions(notice: Notice, canRequireAuthentication: boolean): NonNullable<Notice["actions"]> {
  const actions = notice.actions ?? [];
  if (actions.some(a => a.authenticationRequired === true && a.replyPlaceholder !== undefined)) {
    // Android asks for the unlock when a button is pressed, not when a reply is sent.
    throw new PlatformError("UNSUPPORTED_OPTION", "a button with a reply field cannot require authentication");
  }
  return canRequireAuthentication ? actions : actions.filter(a => a.authenticationRequired !== true);
}
