import { PlatformError, type Feed, type PlatformErrorCode, type UnsupportedMedia } from "@typelith/bindgen-runtime/transport";
export { PlatformError, type PlatformErrorCode, type Feed, type Lease, type Source, type UnsupportedMedia } from "@typelith/bindgen-runtime/transport";
export { ownBytes, type Bytes } from "@typelith/bindgen-runtime/bytes";
export type { OwnedSource } from "@typelith/bindgen-runtime/source";

export interface MediaRequest { url: string; headers?: Readonly<Record<string, string>> }

/** Snapshot once so that the values sent are the ones checked. Never echo a header. */
export function mediaRequest(source: string | MediaRequest): { url: string; headers: ReadonlyMap<string, string> } {
  const url = typeof source === "string" ? source : source?.url;
  if (!url || typeof url !== "string") throw new PlatformError("UNSUPPORTED_OPTION", "media URL must be non-empty");
  const headers = new Map<string, string>();
  const fields = typeof source === "string" ? undefined : source.headers;
  for (const [name, value] of Object.entries(fields ?? {})) {
    if (!name.trim() || typeof value !== "string" || /[\r\n]/.test(name) || /[\r\n]/.test(value))
      throw new PlatformError("UNSUPPORTED_OPTION", "invalid media request header");
    headers.set(name, value);
  }
  return { url, headers };
}

/** What a player of @lapisui/audio or @lapisui/video does.
 * `playing` also while it waits for data. `paused`: not started yet, stopped by the application, or by the system (its media buttons, another
 * application's sound, unplugged headphones; it does not go on by itself afterwards). `ended`: played to the end; a seek makes it `paused`.
 * `failed`: it cannot play any more. On UNSUPPORTED_OPTION, `unsupportedMedia` gives the same
 * facts as PlatformError.unsupportedMedia from openAudioPlayer, openVideoPlayer, setNext or play.
 * Linux uses FFmpeg codec names (av1, hevc, h264, aac, ...) and demuxer names (including
 * alias lists like "mov,mp4,m4a,3gp,3g2,mj2"). Android and web omit anything the platform
 * doesn't identify, including the whole object when it gives no specific reason. */
export type PlaybackStatus =
  | { state: "paused" | "playing" | "ended" }
  | { state: "failed"; code: PlatformErrorCode; message: string; unsupportedMedia?: UnsupportedMedia };

export function unsupported(): never {
  throw new PlatformError("UNSUPPORTED_OS");
}

export function webError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error;
  if (error instanceof Error) {
    switch (error.name) {
      case "AbortError": return new PlatformError("USER_CANCELLED", error);
      case "NotAllowedError": case "SecurityError": return new PlatformError("PERMISSION_DENIED", error);
      case "NotSupportedError": return new PlatformError("UNSUPPORTED_OPTION", error);
      case "QuotaExceededError": return new PlatformError("TOO_LARGE", error);
    }
  }
  return new PlatformError("INTERNAL", error);
}

/** Java Closeable.close and releasing a JNI reference are distinct operations.
 * Synchronous host queries must close the resource before returning. */
export function closeOwned(resource: { close_(): void; close(): Promise<void> }): void {
  try { resource.close_(); } finally { resource.close().catch(error => console.error(error)); }
}

/** Gives every chunk of `stream` that is not empty to `write`, in order. When reading or `write` fails, the source is cancelled, for it
 * may hold a file open. Nobody waits for that: a tee branch is not cancelled before its sibling. */
export async function eachChunk(stream: ReadableStream<Uint8Array>, write: (chunk: Uint8Array) => void | Promise<void>): Promise<void> {
  const reader = stream.getReader();
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      if (part.value.byteLength > 0) await write(part.value);
    }
  } catch (error) {
    reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/** Something the user did outside the application's windows, such as a click on a notice. `AppWindow.activate` of @lapisui/window takes it as
 * the reason to come to the front. `activationToken`: what the desktop gave for this one action; a Linux desktop may give none. */
export interface UserAction { readonly activationToken?: string }
