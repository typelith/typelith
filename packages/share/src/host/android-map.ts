// The pure part of @lapisui/share on Android (android.ts; unit-tested without a device): a SharePayload → the Intent extras and MIME.
import { PlatformError } from "@lapisui/capability-types";
import type * as Contract from "../contract.d.ts";

export interface SendExtras {
  /** EXTRA_TEXT: the text, then the url on its own line (Android has no separate url extra). */
  readonly text: string | undefined;
  /** EXTRA_SUBJECT (mail / messaging apps) and EXTRA_TITLE (the chooser preview). */
  readonly title: string | undefined;
  /** Whether files are attached (staged through LapisFileProvider with URI read grants). */
  readonly fileCount: number;
}

/** Computes the narrowest MIME type covering every shared file (same exact → exact; same type/* → type/*; else *\/*). */
export function commonMimeType(mimes: readonly string[]): string {
  if (mimes.length === 0) return "text/plain";
  const norm = mimes.map(m => (m.trim() || "application/octet-stream").toLowerCase());
  const first = norm[0]!;
  if (norm.every(m => m === first)) return first;
  const slash = first.indexOf("/");
  if (slash > 0) {
    const prefix = first.slice(0, slash + 1);
    if (norm.every(m => m.startsWith(prefix))) return `${prefix}*`;
  }
  return "*/*";
}

/** Validates a SharePayload and extracts text/title/fileCount. An empty payload or invalid URL is UNSUPPORTED_OPTION. */
export function sendExtras(payload: Contract.SharePayload): SendExtras {
  if (payload.url !== undefined && !URL.canParse(payload.url)) throw new PlatformError("UNSUPPORTED_OPTION", "url is not a URL");
  const fileCount = payload.files?.length ?? 0;
  const text = [payload.text, payload.url].filter((p): p is string => p !== undefined && p !== "").join("\n");
  if (text === "" && payload.title === undefined && fileCount === 0) throw new PlatformError("UNSUPPORTED_OPTION", "nothing to share");
  return { text: text === "" ? undefined : text, title: payload.title, fileCount };
}

/** `canShare`: the same decision without the throw. */
export function shareable(payload: Contract.SharePayload | undefined): boolean {
  if (payload === undefined) return true;
  try { sendExtras(payload); return true; } catch { return false; }
}
