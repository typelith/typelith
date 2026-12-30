import type { Feed, Lease, MediaRequest, PlaybackStatus, Source } from "@lapisui/capability-types";

// Native projects have no DOM constructors. Keep the browser element type when present.
type WebElement = typeof globalThis extends { HTMLVideoElement: { prototype: infer E } } ? E : never;

export interface VideoOptions { muted?: boolean; autoplay?: boolean }
/** Seconds. Unknown duration is null, unknown buffered end is zero. seek still takes milliseconds. */
export interface VideoPlaybackProgress { position: number; duration: number | null; buffered: number }
export type VideoPresentation =
  | { kind: "texture"; slot: "ExternalTextureSlot"; id: string; generation: number; width: number; height: number }
  | { kind: "platform-view"; slot: "PlatformViewSlot"; id: string; generation: number; reason: "secure" | "picture-in-picture" }
  | { kind: "web"; element: WebElement; pictureInPicture: boolean };
/** A view borrows the current presentation. Re-query on changes without recreating the player. */
export interface VideoView {
  /** On Android and Linux the last picture stays available after ended or failed until close(). */
  presentation(): VideoPresentation;
  onPresentationChange(listener: (value: VideoPresentation) => void): Lease;
}
/** On Android and Linux use showVideo from @lapisui/video/preview. Web takes URLs without request headers. */
export interface VideoPlayer extends Lease, VideoView {
  /** From the start again once it has ended. Rejects when the browser does not let it play (PERMISSION_DENIED: it wants a click first), and the
   * status stays as it was. Linux needs PulseAudio for unmuted sound. PulseAudio moves playback when the output changes.
   * Losing the server fails the player. */
  play(): Promise<void>;
  /** null for local input. HTTPS after redirects on native, the element address on the web. */
  connection(): { encrypted: boolean } | null;
  pause(): Promise<void>;
  /** Android and Linux streams start at zero with null duration, reject seek with UNSUPPORTED_OPTION and reopen on replay. */
  seek(positionMs: number): Promise<void>;
  progress(): Promise<VideoPlaybackProgress>;
  /** Linux supports 0.5 to 2 by resampling, which also changes pitch. */
  setRate(rate: number): Promise<void>;
  status(): Promise<PlaybackStatus>;
  /** The status now, then every change, whoever caused it; a slow reader gets the last one only. Ends when the player is closed. */
  changes(): Feed<PlaybackStatus>;
  /** NOT_IMPLEMENTED on Android, UNSUPPORTED_OS on Linux. */
  enterPictureInPicture(): Promise<void>;
  exitPictureInPicture(): Promise<void>;
}
/** On Linux, openVideoPlayer rejects on open or first decode failure. Later failures appear in status() with the same code and message.
 * For media refusals see PlatformError.unsupportedMedia and PlaybackStatus.unsupportedMedia (UNSUPPORTED_OPTION).
 * TOO_LARGE covers other decoding limits, CORRUPT means damaged media. INTERNAL distinguishes source and memory failures by message.
 * While waiting for data playback stays playing with a stationary clock. On Android and Linux a read waiting 30 seconds fails with TIMED_OUT.
 * Linux refuses PQ at open if signalled by the stream, otherwise on the first PQ picture. Android also refuses PQ.
 * Both display HLG as an ordinary BT.2020 picture without tone mapping. Apple platforms provide types only.
 * Android accepts 8-bit YUV and, from API 31, 10-bit P010. If the device cannot deliver HLG frames,
 * unsupportedMedia.transfer is "hlg" at open or in failed playback. Ask the server for an SDR version. */
export declare function openVideoPlayer(source: string | Source | MediaRequest, options?: VideoOptions): Promise<VideoPlayer>;
