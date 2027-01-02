import { latest } from "./feed.js";
import { PlatformError, type Feed, type PlaybackStatus } from "./index.js";

export function connectionOf(media: HTMLMediaElement): { encrypted: boolean } | null {
  const scheme = /^(https?):/i.exec(media.currentSrc || media.src);
  return scheme ? { encrypted: scheme[1]!.toLowerCase() === "https" } : null;
}

export function progressOf({ currentTime, duration, buffered }: HTMLMediaElement) {
  return { position: currentTime, duration: Number.isFinite(duration) ? duration : null,
    buffered: buffered.length ? buffered.end(buffered.length - 1) : 0 };
}

/** What a browser's audio or video element does. */
export function statusOf(media: HTMLMediaElement): PlaybackStatus {
  if (media.error) return { state: "failed", code: "INTERNAL", message: media.error.message };
  return { state: media.ended ? "ended" : media.paused ? "paused" : "playing" };
}

/** Its status now and every change until `open` is aborted or `caller` is aborted. */
export function statusChanges(media: HTMLMediaElement, open: AbortSignal, caller?: AbortSignal): Feed<PlaybackStatus> {
  return latest<PlaybackStatus>(async (emit, signal, end) => {
    if (open.aborted) throw new PlatformError("HARDWARE_UNAVAILABLE");
    let told: string | undefined;
    const tell = () => {
      const now = statusOf(media);
      if (now.state !== told) { told = now.state; emit(now); }
    };
    open.addEventListener("abort", end, { once: true, signal });
    for (const event of ["play", "pause", "ended", "seeked", "error"]) media.addEventListener(event, tell, { signal });
    tell();
  }, caller);
}
