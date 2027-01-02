import { PlatformError } from "@lapisui/capability-types";
import type { Interaction } from "./desktop.js";

export const missing = -25300; // errSecItemNotFound
export const duplicate = -25299; // errSecDuplicateItem
export const interactionNotAllowed = -25308; // errSecInteractionNotAllowed

export function checkStatus(status: number, interaction?: Interaction): void {
  switch (status) {
    case 0: return;
    case interactionNotAllowed: throw new PlatformError(interaction === "deny" ? "PERMISSION_DENIED" : "LOCKED");
    case -128: throw new PlatformError("USER_CANCELLED"); // errSecUserCanceled
    case -25293: throw new PlatformError("PERMISSION_DENIED"); // errSecAuthFailed
    default: throw new PlatformError("INTERNAL", String(status));
  }
}

export function checkUnlocked(state: number): void {
  if ((state & 1) === 0) throw new PlatformError("LOCKED"); // kSecUnlockStateStatus
}

export function application(bundle: string | undefined, path: string): string {
  const service = bundle || path.slice(path.lastIndexOf("/") + 1);
  if (!service) throw new PlatformError("INTERNAL");
  return service;
}

export function verified(outcome: boolean | null): void {
  if (outcome === true) return;
  if (outcome === null) throw new PlatformError("USER_CANCELLED");
  if (outcome === false) throw new PlatformError("PERMISSION_DENIED");
  throw new PlatformError("INTERNAL");
}
