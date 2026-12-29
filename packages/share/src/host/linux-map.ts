// SharePayload → the Email portal's fields (no bus; unit-tested).
import type { SharePayload } from "../contract.d.ts";

export function hasContent(payload: SharePayload): boolean {
  return [payload.title, payload.text, payload.url].some(v => v !== undefined && v !== "");
}

/** text and url, one paragraph each; well-formed, as D-Bus is UTF-8. */
export function bodyOf(payload: SharePayload): string {
  return [payload.text, payload.url].filter((v): v is string => v !== undefined && v !== "").join("\n\n").toWellFormed();
}
