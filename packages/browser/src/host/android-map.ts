// The pure part of @lapisui/browser on Android (android.ts; unit-tested without a device).
import { PlatformError } from "@lapisui/capability-types";

/** "#rgb" / "#rrggbb" → the signed ARGB int Android takes (opaque). */
export function colorOf(css: string): number {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css);
  if (m === null) throw new PlatformError("UNSUPPORTED_OPTION", "toolbarColor is #rgb or #rrggbb");
  const hex = m[1]!.length === 3 ? [...m[1]!].map(c => c + c).join("") : m[1]!;
  return (0xff000000 | parseInt(hex, 16)) | 0;
}

/** Validates the single OAuth2 `state` query parameter in a callback URL. */
export function validateState(callbackUrl: string, expectedState: string): boolean {
  if (!URL.canParse(callbackUrl)) return false;
  const states = new URL(callbackUrl).searchParams.getAll("state");
  return states.length === 1 && states[0] === expectedState;
}
