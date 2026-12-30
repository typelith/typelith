// Pure helpers for @lapisui/picker on Android (android.ts; unit-tested without a device).
import { PlatformError } from "@lapisui/capability-types";
import type * as Contract from "../contract.ts";

/** Collects unique MIME types from FileType filters; returns empty array when unconstrained. */
export function mimeTypesOf(types: readonly Contract.FileType[] | undefined): readonly string[] {
  if (types === undefined || types.length === 0) return [];
  const out: string[] = [];
  for (const t of types) {
    for (const mime of Object.keys(t.accept)) {
      const clean = mime.trim();
      if (clean !== "" && !out.includes(clean)) out.push(clean);
    }
  }
  return out;
}

/** Whether to use Android 13+ Photo Picker (ACTION_PICK_IMAGES) vs SAF ACTION_OPEN_DOCUMENT for pickMedia. */
export function mediaIntentSpec(opts: Contract.MediaOptions | undefined, sdk: number): {
  readonly action: string;
  readonly mimeType: string;
  readonly extraMimeTypes: readonly string[];
  readonly maxItems: number;
  readonly photoPicker: boolean;
} {
  const maxItems = opts?.maxItems ?? 1;
  const mediaTypes = opts?.mediaTypes ?? ["image", "video"];
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || mediaTypes.length === 0) {
    throw new PlatformError("UNSUPPORTED_OPTION", "invalid pickMedia options");
  }
  const hasAudio = mediaTypes.includes("audio");
  const photoPicker = sdk >= 33 && !hasAudio;
  const mimes = mediaTypes.map(t => `${t}/*`);
  const mimeType = mimes.length === 1 ? mimes[0]! : "*/*";
  return {
    action: photoPicker ? "android.provider.action.PICK_IMAGES" : "android.intent.action.OPEN_DOCUMENT",
    mimeType,
    extraMimeTypes: photoPicker ? [] : mimes,
    maxItems,
    photoPicker,
  };
}
