// Synthesis: Android and macOS. Recognition: Android. Elsewhere NOT_IMPLEMENTED, except recognition on Linux, which has no system
// recognizer: UNSUPPORTED_OS.
import type { Feed, Lease } from "@lapisui/capability-types";

/** Synthesis needs no microphone or recognition grant. */
export interface Voice {
  readonly id: string;
  readonly name: string;
  readonly language: string;
}
export interface Utterance extends Lease {
  /** Closing stops playback. No audio focus is requested. */
  readonly finished: Promise<void>;
}
/** Empty on a device without a speech engine. */
export declare function listVoices(): Promise<readonly Voice[]>;
/** `finished` rejects with UNSUPPORTED_OPTION when the device has no such voice, or none for the language, and with HARDWARE_UNAVAILABLE
 * when it has no speech engine. */
export declare function speak(text: string, options?: { voiceId?: string; language?: string }): Promise<Utterance>;

// /recognize only
export type SpeechPermission = "prompt" | "denied" | "restricted" | "granted";
export interface Permissions {
  readonly microphone: SpeechPermission;
  readonly recognition: SpeechPermission | "not-required";
}
export interface RecognitionOptions {
  readonly language: string;
  /** True uses the on-device recognizer, never cloud processing. ON_DEVICE_UNAVAILABLE on Android <=30 or without an
   * on-device recognizer. The language is not checked before the microphone opens: a language the recognizer does not
   * support fails the feed with ON_DEVICE_UNAVAILABLE, one that is supported but not downloaded with INTERNAL. */
  readonly onDeviceOnly: boolean;
}
export interface Transcript {
  readonly text: string;
  readonly final: boolean;
}
export declare function getPermissions(): Promise<Permissions>;
export declare function requestPermissions(): Promise<Permissions>;
/** Closing the feed stops capture and releases the audio session. */
export declare function recognize(options: RecognitionOptions): Promise<Feed<Transcript>>;
