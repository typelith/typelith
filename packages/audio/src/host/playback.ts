import { PlatformError, type PlaybackStatus, type UnsupportedMedia } from "@lapisui/capability-types";

/** Native players send a tab-separated header before the first colon. */
export function parseError(raw: string): PlatformError {
  const at = raw.indexOf(":");
  if (at <= 0) return new PlatformError("INTERNAL", raw);
  const [code, reason, container, videoCodec, audioCodec, transfer, width, height] = raw.slice(0, at).split("\t");
  const e = PlatformError.fromWire(code!, raw.slice(at + 1));
  if (code === "UNSUPPORTED_OPTION" && reason) {
    const media: UnsupportedMedia = { reason: reason as UnsupportedMedia["reason"] };
    if (container) media.container = container;
    if (videoCodec) media.videoCodec = videoCodec;
    if (audioCodec) media.audioCodec = audioCodec;
    if (transfer === "sdr" || transfer === "pq" || transfer === "hlg") media.transfer = transfer;
    if (Number(width) > 0) media.width = Number(width);
    if (Number(height) > 0) media.height = Number(height);
    e.unsupportedMedia = media;
  }
  return e;
}

export function statusOf(state: string | undefined, error = state): PlaybackStatus {
  if (state === "playing" || state === "paused" || state === "ended") return { state };
  const { code, message, unsupportedMedia } = parseError(error ?? "");
  return unsupportedMedia ? { state: "failed", code, message, unsupportedMedia } : { state: "failed", code, message };
}
