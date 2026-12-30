// The buttons of a notice, on every platform.
import { PlatformError } from "@lapisui/capability-types";
import type { Notice } from "../contract.d.ts";

/** The buttons to show: one that needs an unlocked device is left out where the platform cannot keep that promise. */
export function shownActions(notice: Notice, canRequireAuthentication: boolean): NonNullable<Notice["actions"]> {
  const actions = notice.actions ?? [];
  if (actions.some(a => a.authenticationRequired === true && a.replyPlaceholder !== undefined)) {
    // Android asks for the unlock when a button is pressed, not when a reply is sent.
    throw new PlatformError("UNSUPPORTED_OPTION", "a button with a reply field cannot require authentication");
  }
  return canRequireAuthentication ? actions : actions.filter(a => a.authenticationRequired !== true);
}
