import type { Feed, Lease, MediaRequest, OwnedSource, PlaybackStatus } from "@lapisui/capability-types";

// Playback: Android, Linux and the Web. Recording (/record): Android and the Web. Other hosts reject with
// NOT_IMPLEMENTED, and openPcmStream does so everywhere. Playback never opens a microphone.
// setNowPlaying resolves without effect on Linux without a session bus and in a browser without mediaSession.
export interface NowPlaying { title: string; artist?: string; album?: string; artwork?: Uint8Array }
/** Times in seconds. buffered is the buffered end (0 if unknown). track starts at 0. */
export interface AudioPlaybackProgress { position: number; duration: number | null; buffered: number; track: number }
export type PlaybackCommand = "next" | "previous";
export interface AudioPlayer extends Lease {
  /** From the start again once it has ended. Rejects when the system does not let it play, and the status stays as it was:
   * PERMISSION_DENIED where a browser wants a click first, SYSTEM_POLICY where Android keeps the sound for another application.
   * Linux rejects with HARDWARE_UNAVAILABLE without PulseAudio. PulseAudio moves playback when the output changes.
   * Losing the server fails the player. */
  play(): Promise<void>;
  /** null for local input. HTTPS after redirects on native, the element address on the web. */
  connection(): { encrypted: boolean } | null;
  pause(): Promise<void>;
  /** Android and Linux streams start at zero with null duration, reject seek with UNSUPPORTED_OPTION and reopen on replay. */
  seek(seconds: number): Promise<void>;
  progress(): Promise<AudioPlaybackProgress>;
  /** Replaces the following track. Resolves when ready. null cancels it. Linux stays playing at the boundary until preparation finishes. */
  setNext(source: string | MediaRequest | null): Promise<void>;
  /** Current track number and each automatic advance. A slow reader gets the latest. */
  tracks(): Feed<number>;
  /** Queued system button presses while subscribed. The application chooses what to play. */
  commands(): Feed<PlaybackCommand>;
  setNowPlaying(metadata: NowPlaying | null): Promise<void>;
  status(): Promise<PlaybackStatus>;
  /** The status now, then every change, whoever caused it; a slow reader gets the last one only. Ends when the player is closed. */
  changes(): Feed<PlaybackStatus>;
}
/** On Linux, openAudioPlayer rejects on open or first decode failure. Later failures appear in status() with the same code and message.
 * For media refusals see PlatformError.unsupportedMedia and PlaybackStatus.unsupportedMedia (UNSUPPORTED_OPTION).
 * TOO_LARGE covers other decoding limits, CORRUPT means damaged media. INTERNAL distinguishes source and memory failures by message.
 * While waiting for data playback stays playing with a stationary clock. On Android and Linux a read waiting 30 seconds fails with TIMED_OUT. */
export declare function openAudioPlayer(source: string | MediaRequest): Promise<AudioPlayer>;

export interface Recorder extends Lease { stop(): Promise<OwnedSource> }
// The intended layout of a native single-producer ring; no platform provides it yet.
// Interleaved float32 frames follow the 256-byte header.
// Only the producer writes offset 64, only the consumer writes 128. Full drops newest.
// A non-real-time helper increments the wake generation at 192.
export interface PcmStream extends Lease {
  readonly buffer: SharedArrayBuffer;
  readonly channels: number;
  readonly sampleRate: number;
  readonly capacityFrames: number;
  readonly overflow: "drop-newest";
}
export declare function microphonePermission(): Promise<"prompt" | "granted" | "denied">;
export declare function record(options?: { mimeType?: string }): Promise<Recorder>;
export declare function openPcmStream(options: { channels: 1 | 2; sampleRate: number }): Promise<PcmStream>;
