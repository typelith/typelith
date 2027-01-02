// Process-wide Android audio focus, becoming-noisy receiver, and framework MediaSession over `jni` of `lith:ffi`.
// Shared process state (one AudioFocusRequest, one BroadcastReceiver, one MediaSession across main program and Workers)
// lives in LapisAudioSession.java; metadata, artwork downscaling, and PlaybackState construction stay in TypeScript.
import type { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application } from "@typelith/bindgen-android/context";
import {
  BitmapFactory, BitmapFactory_Options, Context, LapisAudioSession, LapisAudioSession_PauseHook,
  LapisAudioSession_SessionCallback, MediaMetadata, MediaMetadata_Builder, PlaybackState,
  PlaybackState_Builder,
} from "../gen/android.gen.js";

let appContext: Context | undefined;
export const app = (): Context => appContext ??= new Context(application());

// ---- Process-wide audio focus & becoming-noisy (per-player token in this isolate) ----
interface FocusEntry {
  token: number;
  hook: jni.Implementation<"lith.lapis.LapisAudioSession$PauseHook">;
}
const focusEntries = new Map<() => void, FocusEntry>();

export function requestMediaFocus(onPause: () => void): boolean {
  let entry = focusEntries.get(onPause);
  if (entry === undefined) {
    // PauseHook runs on MAIN (focus loss / becoming-noisy): void + timeout: 0.
    const hook = LapisAudioSession_PauseHook.implement({ onPause }, 0);
    const token = LapisAudioSession.acquireFocus(application(), 0, hook);
    if (token === 0) {
      hook.close();
      return false;
    }
    focusEntries.set(onPause, { token, hook });
    return true;
  }
  const token = LapisAudioSession.acquireFocus(application(), entry.token, entry.hook);
  if (token === 0) return false;
  entry.token = token;
  return true;
}

export function releaseMediaFocus(onPause: () => void): void {
  const entry = focusEntries.get(onPause);
  if (entry === undefined) return;
  focusEntries.delete(onPause);
  try { LapisAudioSession.releaseFocus(application(), entry.token); } catch {}
  const hook = entry.hook;
  queueMicrotask(() => hook.close());
}

// ---- Process-wide framework MediaSession ----
export interface SessionOwner {
  readonly state: string;
  readonly hasError: boolean;
  readonly hasCommands: boolean;
  positionMs(): number;
  onSystemPlay(): void;
  onSystemPause(): void;
  onSystemSeekTo(ms: number): void;
  onSystemCommand(command: "next" | "previous"): void;
}

interface SessionEntry {
  token: number;
  cb: jni.Implementation<"lith.lapis.LapisAudioSession$SessionCallback">;
}
const sessionEntries = new Map<SessionOwner, SessionEntry>();

function buildPlaybackState(owner: SessionOwner, positionMs?: number): PlaybackState | null {
  const playing = owner.state === "playing";
  const state = playing ? PlaybackState.STATE_PLAYING : owner.hasError ? PlaybackState.STATE_ERROR : PlaybackState.STATE_PAUSED;
  const actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_SEEK_TO
    | (owner.hasCommands ? PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS : 0n);
  const pos = positionMs !== undefined ? BigInt(positionMs) : BigInt(owner.positionMs());
  using pb = PlaybackState_Builder.create();
  pb.setActions(actions)?.close();
  pb.setState(state, pos, playing ? 1.0 : 0.0)?.close();
  return pb.build();
}

/** The session shows what the player that owns it does. */
export function updateSession(owner: SessionOwner, positionMs?: number): void {
  const entry = sessionEntries.get(owner);
  if (entry === undefined) return;
  using built = buildPlaybackState(owner, positionMs);
  if (built !== null) LapisAudioSession.updateSession(entry.token, built);
}

function decodeArtwork(bytes: Uint8Array): jni.Instance<"android.graphics.Bitmap"> | null {
  using opts = BitmapFactory_Options.create();
  opts.inJustDecodeBounds = true;
  BitmapFactory.decodeByteArray(bytes, 0, bytes.byteLength, opts)?.close();
  opts.inJustDecodeBounds = false;
  let sample = 1;
  const side = Math.max(opts.outWidth, opts.outHeight);
  while (side > 512 * sample) sample *= 2;
  opts.inSampleSize = sample;
  return BitmapFactory.decodeByteArray(bytes, 0, bytes.byteLength, opts);
}

export function setSessionMetadata(owner: SessionOwner, metadata: Contract.NowPlaying | null): void {
  if (metadata === null) {
    clearSession(owner);
    return;
  }
  using b = MediaMetadata_Builder.create();
  b.putString(MediaMetadata.METADATA_KEY_TITLE, metadata.title ?? "")?.close();
  if (metadata.artist !== undefined) b.putString(MediaMetadata.METADATA_KEY_ARTIST, metadata.artist)?.close();
  if (metadata.album !== undefined) b.putString(MediaMetadata.METADATA_KEY_ALBUM, metadata.album)?.close();
  if (metadata.artwork !== undefined) {
    using art = decodeArtwork(metadata.artwork);
    if (art === null) throw new PlatformError("UNSUPPORTED_OPTION", "invalid artwork");
    b.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art)?.close();
  }
  using builtMeta = b.build();
  using builtState = buildPlaybackState(owner);
  let entry = sessionEntries.get(owner);
  if (entry === undefined) {
    // SessionCallback runs on MAIN: all void + timeout: 0 so lock-screen/headset dispatches never stall UI.
    const cb = LapisAudioSession_SessionCallback.implement({
      onPlay: () => owner.onSystemPlay(),
      onPause: () => owner.onSystemPause(),
      onSkipToNext: () => owner.onSystemCommand("next"),
      onSkipToPrevious: () => owner.onSystemCommand("previous"),
      onSeekTo: pos => {
        const clamped = pos < 0n ? 0 : pos > 0x7fffffffn ? 0x7fffffff : Number(pos);
        owner.onSystemSeekTo(clamped);
      },
    }, 0);
    const token = LapisAudioSession.claimSession(application(), 0, cb, builtMeta, builtState);
    sessionEntries.set(owner, { token, cb });
  } else {
    entry.token = LapisAudioSession.claimSession(application(), entry.token, entry.cb, builtMeta, builtState);
  }
}

export function clearSessionMetadata(owner: SessionOwner): void {
  const entry = sessionEntries.get(owner);
  if (entry !== undefined) LapisAudioSession.clearSessionMetadata(entry.token);
}

export function clearSession(owner: SessionOwner): void {
  const entry = sessionEntries.get(owner);
  if (entry === undefined) return;
  sessionEntries.delete(owner);
  try { LapisAudioSession.clearSession(entry.token); } catch {}
  const cb = entry.cb;
  queueMicrotask(() => cb.close());
}
