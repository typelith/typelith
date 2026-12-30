// Android: @lapisui/audio main entry (0 microphone permissions).
// Uses pure framework MediaPlayer, AudioManager focus/noisy coordinator, and android.media.session.MediaSession.
import type * as Contract from "../contract.d.ts";
import { mediaRequest, PlatformError, type MediaRequest, type Feed, type PlaybackStatus } from "@lapisui/capability-types";
import { latest, queuedFeed, type EventFeed } from "@lapisui/capability-types/feed";
import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../gen/android.jni.gen.js";
import { Context, LapisAudio, LapisContext, installTransport } from "../gen/android.gen.js";
import { parseError, statusOf } from "./playback.js";
export { parseError };

const applicationContext = androidApplication(createAndroidBinding(JNI_TABLE, installTransport), () => LapisContext.application());

class AndroidAudioPlayer implements Contract.AudioPlayer {
  readonly #app: Context;
  #id: number;
  readonly #open = new AbortController();

  constructor(app: Context, id: number) {
    this.#app = app;
    this.#id = id;
  }

  #checkOpen(): number {
    if (this.#id <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE", "audio player is closed");
    return this.#id;
  }

  async play(): Promise<void> {
    const err = LapisAudio.play(this.#app, this.#checkOpen());
    if (err !== undefined && err !== "") throw parseError(err);
  }

  async pause(): Promise<void> {
    const err = LapisAudio.pause(this.#checkOpen());
    if (err !== undefined && err !== "") throw parseError(err);
  }

  async seek(seconds: number): Promise<void> {
    const id = this.#checkOpen();
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new PlatformError("UNSUPPORTED_OPTION", "seek position must be a non-negative finite number");
    }
    const err = LapisAudio.seek(id, Math.round(seconds * 1000));
    if (err !== undefined && err !== "") throw parseError(err);
  }

  #snapshot() {
    const snapshot = LapisAudio.progress(this.#checkOpen());
    if (!snapshot) throw new PlatformError("INTERNAL", "cannot read playback position");
    return snapshot;
  }

  connection(): { encrypted: boolean } | null {
    const scheme = this.#snapshot()[4];
    return scheme === 0 ? null : { encrypted: scheme === 2 };
  }

  async progress(): Promise<Contract.AudioPlaybackProgress> {
    const [position, duration, buffered, track] = this.#snapshot();
    return { position: position! / 1000, duration: duration! < 0 ? null : duration! / 1000, buffered: buffered! / 1000, track: track! };
  }

  async setNext(source: string | MediaRequest | null): Promise<void> {
    const id = this.#checkOpen();
    const request = source === null ? undefined : mediaRequest(source);
    return new Promise<void>((resolve, reject) => {
      LapisAudio.setNext(id, request?.url, request?.headers, (code, message) => {
        if (code) reject(parseError(`${code}:${message ?? ""}`));
        else resolve();
      });
    });
  }

  tracks(): Feed<number> {
    const id = this.#checkOpen();
    return latest<number>(async (emit, signal) => {
      const watch = LapisAudio.watchTracks(id, emit);
      signal.addEventListener("abort", () => LapisAudio.unwatchPlayer(id, watch), { once: true });
    }, this.#open.signal);
  }

  commands(): Feed<Contract.PlaybackCommand> {
    const id = this.#checkOpen();
    const close = () => { void feed.close(); };
    const feed: EventFeed<Contract.PlaybackCommand> = queuedFeed(() => {
      this.#open.signal.removeEventListener("abort", close);
      LapisAudio.unwatchPlayer(id, watch);
    }, { discardOnClose: true });
    const watch = LapisAudio.watchCommands(id, command => {
      if (command === "next" || command === "previous") feed.push(command);
    });
    this.#open.signal.addEventListener("abort", close, { once: true });
    return feed;
  }

  async setNowPlaying(metadata: Contract.NowPlaying | null): Promise<void> {
    const id = this.#checkOpen();
    const err = LapisAudio.setNowPlaying(this.#app, id, metadata === null,
      metadata?.title, metadata?.artist, metadata?.album, metadata?.artwork);
    if (err !== undefined && err !== "") throw parseError(err);
  }

  async status(): Promise<PlaybackStatus> {
    const now = LapisAudio.playerStatus(this.#checkOpen()) ?? "";
    if (now.startsWith("failed:")) return statusOf("failed", now.slice("failed:".length));
    if (now.includes(":")) throw parseError(now);
    return statusOf(now);
  }

  changes(): Feed<PlaybackStatus> {
    const id = this.#checkOpen();
    return latest<PlaybackStatus>(async (emit, signal) => {
      const watch = LapisAudio.watchPlayer(id, (state, error) => { if (!signal.aborted) emit(statusOf(state, error)); });
      signal.addEventListener("abort", () => { LapisAudio.unwatchPlayer(id, watch); }, { once: true });
    }, this.#open.signal);
  }

  async close(): Promise<void> {
    if (this.#id <= 0) return;
    const id = this.#id;
    this.#id = 0;
    this.#open.abort();
    LapisAudio.closePlayer(this.#app, id);
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

/** A video output already opened this player in the same firmware registry. */
export function androidPlayer(id: number): Contract.AudioPlayer {
  return new AndroidAudioPlayer(applicationContext(), id);
}

export const openAudioPlayer: typeof Contract.openAudioPlayer = async source => {
  const { url, headers } = mediaRequest(source);
  const app = applicationContext();
  const id = await new Promise<number>((resolve, reject) => {
    LapisAudio.openAudioPlayer(app, url, headers, (playerId, errCode, errMsg) => {
      if (errCode !== undefined && errCode !== "") reject(parseError(`${errCode}:${errMsg ?? ""}`));
      else if (playerId <= 0) reject(new PlatformError("INTERNAL", "failed to open audio player"));
      else resolve(playerId);
    });
  });
  return new AndroidAudioPlayer(app, id);
};
