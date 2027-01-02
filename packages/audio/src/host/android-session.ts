// Process-wide Android audio focus, becoming-noisy receiver, and framework MediaSession over `jni` of `lith:ffi`.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application, systemService } from "@typelith/bindgen-android/context";
import {
  AudioAttributes, AudioAttributes_Builder, AudioFocusRequest_Builder, AudioManager,
  AudioManager_OnAudioFocusChangeListener, BitmapFactory, BitmapFactory_Options, Context, Handler,
  Intent, IntentFilter, Looper, MediaMetadata, MediaMetadata_Builder, MediaSession, PlaybackState,
  PlaybackState_Builder, type AudioFocusRequest,
} from "../gen/android.gen.js";

const AUDIO_SERVICE = "audio"; // Context.AUDIO_SERVICE

let appContext: Context | undefined;
export const app = (): Context => appContext ??= new Context(application());

let cachedMainHandler: Handler | undefined;
function mainHandler(): Handler {
  if (cachedMainHandler !== undefined) return cachedMainHandler;
  using looper = Looper.getMainLooper();
  if (looper === null) throw new PlatformError("INTERNAL", "missing Android main looper");
  cachedMainHandler = Handler.create(looper);
  return cachedMainHandler;
}

// ---- Process-wide audio focus & becoming-noisy ----
const activePauseHooks = new Set<() => void>();
let focusRequest: AudioFocusRequest | null = null;
let focusListener: jni.Implementation<"android.media.AudioManager$OnAudioFocusChangeListener"> | null = null;
let noisyExt: jni.Extension<"android.content.BroadcastReceiver", readonly []> | null = null;
let noisyReceiver: jni.Instance<"android.content.BroadcastReceiver"> | null = null;
let hasFocus = false;

function pauseAllActive(): void {
  for (const hook of [...activePauseHooks]) {
    try { hook(); } catch {}
  }
}

export function requestMediaFocus(onPause: () => void): boolean {
  activePauseHooks.add(onPause);
  using rawAm = systemService(AUDIO_SERVICE);
  if (rawAm === null) return false;
  using am = new AudioManager(rawAm.as("android.media.AudioManager"));
  if (!hasFocus) {
    if (focusListener === null) {
      // Main-thread AudioFocus callback: void + timeout: 0 so the UI thread never waits on TS.
      focusListener = AudioManager_OnAudioFocusChangeListener.implement({
        onAudioFocusChange(change) {
          // Without the focus, the next play() asks for it again.
          if (change === AudioManager.AUDIOFOCUS_GAIN) hasFocus = focusRequest !== null;
          if (change === AudioManager.AUDIOFOCUS_LOSS || change === AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            hasFocus = false;
            pauseAllActive();
          }
        },
      }, 0);
    }
    using ab = AudioAttributes_Builder.create();
    ab.setUsage(AudioAttributes.USAGE_MEDIA)?.close();
    ab.setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)?.close();
    using attrs = ab.build();
    using fb = AudioFocusRequest_Builder.create(AudioManager.AUDIOFOCUS_GAIN);
    if (attrs !== null) fb.setAudioAttributes(attrs)?.close();
    fb.setOnAudioFocusChangeListener(focusListener, mainHandler())?.close();
    focusRequest?.close();
    focusRequest = fb.build();
    if (focusRequest === null) return false;
    hasFocus = am.requestAudioFocus(focusRequest) === AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
  }
  if (!hasFocus) return false;
  if (noisyReceiver === null) {
    try {
      // Becoming-noisy broadcast arrives on main thread: void + timeout: 0.
      noisyExt = jni.find("android.content.BroadcastReceiver").extend({
        arguments: [],
        methods: {
          onReceive: {
            arguments: ["android.content.Context?", "android.content.Intent?"], return: "void", timeout: 0,
            call(self, ctx, rawIntent) {
              self.close();
              ctx?.close();
              using intent = Intent.$of(rawIntent);
              if (intent?.getAction() === AudioManager.ACTION_AUDIO_BECOMING_NOISY) pauseAllActive();
            },
          },
        },
      });
      noisyReceiver = noisyExt.create();
      using filter = IntentFilter.create(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
      app().registerReceiver(noisyReceiver, filter)?.close();
    } catch {
      noisyReceiver?.close();
      noisyExt?.close();
      noisyReceiver = null;
      noisyExt = null;
    }
  }
  return true;
}

export function releaseMediaFocus(onPause: () => void): void {
  activePauseHooks.delete(onPause);
  if (activePauseHooks.size > 0) return;
  if (noisyReceiver !== null) {
    try { app().unregisterReceiver(noisyReceiver); } catch {}
    noisyReceiver.close();
    noisyReceiver = null;
  }
  noisyExt?.close();
  noisyExt = null;
  if (focusRequest !== null) {
    try {
      using rawAm = systemService(AUDIO_SERVICE);
      if (rawAm !== null) {
        using am = new AudioManager(rawAm.as("android.media.AudioManager"));
        am.abandonAudioFocusRequest(focusRequest);
      }
    } catch {}
    focusRequest.close();
    focusRequest = null;
    hasFocus = false;
  }
  focusListener?.close();
  focusListener = null;
}

// ---- Framework MediaSession (zero AndroidX) ----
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

let mediaSession: MediaSession | null = null;
let sessionExt: jni.Extension<"android.media.session.MediaSession$Callback", readonly []> | null = null;
let sessionCb: jni.Instance<"android.media.session.MediaSession$Callback"> | null = null;
let nowPlayingOwner: SessionOwner | null = null;

function ensureSession(): MediaSession {
  if (mediaSession !== null) return mediaSession;
  mediaSession = MediaSession.create(application(), "LapisAudio");
  // MediaSession.Callback runs on MAIN: all void + timeout: 0 so lock-screen/headset dispatches never stall UI.
  sessionExt = jni.find("android.media.session.MediaSession$Callback").extend({
    arguments: [],
    methods: {
      onPlay: { arguments: [], return: "void", timeout: 0, call(self) { self.close(); nowPlayingOwner?.onSystemPlay(); } },
      onPause: { arguments: [], return: "void", timeout: 0, call(self) { self.close(); nowPlayingOwner?.onSystemPause(); } },
      onSkipToNext: { arguments: [], return: "void", timeout: 0, call(self) { self.close(); nowPlayingOwner?.onSystemCommand("next"); } },
      onSkipToPrevious: { arguments: [], return: "void", timeout: 0, call(self) { self.close(); nowPlayingOwner?.onSystemCommand("previous"); } },
      onSeekTo: {
        arguments: ["long"], return: "void", timeout: 0,
        call(self, pos) {
          self.close();
          const clamped = pos < 0n ? 0 : pos > 0x7fffffffn ? 0x7fffffff : Number(pos);
          nowPlayingOwner?.onSystemSeekTo(clamped);
        },
      },
    },
  });
  sessionCb = sessionExt.create();
  mediaSession.setCallback(sessionCb, mainHandler());
  return mediaSession;
}

/** The session shows what the player that owns it does. */
export function updateSession(owner: SessionOwner, positionMs?: number): void {
  if (mediaSession === null || nowPlayingOwner !== owner) return;
  const playing = owner.state === "playing";
  const state = playing ? PlaybackState.STATE_PLAYING : owner.hasError ? PlaybackState.STATE_ERROR : PlaybackState.STATE_PAUSED;
  const actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_SEEK_TO
    | (owner.hasCommands ? PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS : 0n);
  const pos = positionMs !== undefined ? BigInt(positionMs) : BigInt(owner.positionMs());
  using pb = PlaybackState_Builder.create();
  pb.setActions(actions)?.close();
  pb.setState(state, pos, playing ? 1.0 : 0.0)?.close();
  using built = pb.build();
  if (built !== null) mediaSession.setPlaybackState(built);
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
  const session = ensureSession();
  using built = b.build();
  session.setMetadata(built);
  nowPlayingOwner = owner;
  updateSession(owner);
  session.setActive(true);
}

export function clearSessionMetadata(owner: SessionOwner): void {
  if (nowPlayingOwner === owner && mediaSession !== null) mediaSession.setMetadata(null);
}

export function clearSession(owner: SessionOwner): void {
  if (nowPlayingOwner === owner && mediaSession !== null) {
    mediaSession.setMetadata(null);
    mediaSession.setActive(false);
    nowPlayingOwner = null;
  }
}
