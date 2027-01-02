// Android: @lapisui/audio main entry over `jni` of `lith:ffi` (0 microphone permissions, no LapisAudio.java).
// Drives framework MediaPlayer, AudioManager focus and unplugged headphones, framework MediaSession, and MediaHttp.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { mediaRequest, PlatformError, type Feed, type MediaRequest, type PlaybackStatus } from "@lapisui/capability-types";
import { latest, queued, queuedFeed, type EventFeed } from "@lapisui/capability-types/feed";
import { application } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  AudioAttributes, AudioAttributes_Builder, HashMap, MediaHttp, MediaPlayer,
  MediaPlayer_OnBufferingUpdateListener, MediaPlayer_OnCompletionListener, MediaPlayer_OnPreparedListener,
  PackageItemInfo, PackageManager, PlaybackState, Runnable, Uri,
} from "../gen/android.gen.js";
import {
  app, clearSession, clearSessionMetadata, releaseMediaFocus, requestMediaFocus,
  setSessionMetadata, updateSession, type SessionOwner,
} from "./android-session.js";
import { parseError, statusOf } from "./playback.js";

export { parseError };

const OnErrorListenerClass = jni.find("android.media.MediaPlayer$OnErrorListener");

export interface VideoOutputContext {
  readonly isClosed: () => boolean;
  readonly isCurrentMp: (mp: jni.Instance<"android.media.MediaPlayer">) => boolean;
  readonly status: () => string;
  readonly hasError: () => boolean;
  readonly isReady: () => boolean;
  readonly connection: () => number;
  readonly isLive: () => boolean;
  readonly source: () => jni.Instance<"lith.lapis.MediaHttp"> | null;
  readonly currentMp: () => jni.Instance<"android.media.MediaPlayer"> | null;
  readonly failCurrent: (code: string, message: string) => void;
  readonly pause: () => void;
  readonly close: () => void;
}

export interface VideoOutput {
  probe?(url: string, headers: ReadonlyMap<string, string> | null, input: jni.Instance<"lith.lapis.MediaHttp"> | null): Promise<void>;
  stop?(): void;
  attach(ctx: VideoOutputContext, mp: jni.Instance<"android.media.MediaPlayer">, url: string, headers: ReadonlyMap<string, string> | null): void;
  prepared(mp: jni.Instance<"android.media.MediaPlayer">): void;
  start(mp: jni.Instance<"android.media.MediaPlayer">): void;
  receivedFrame(): boolean;
  pendingError?(): string | null;
  refusal?(): readonly [string, string] | null;
  decoderError?(ctx: VideoOutputContext, message: string): void;
  seek(mp: jni.Instance<"android.media.MediaPlayer">, ms: number): void;
  close(): void;
}

function toJavaMap(headers: ReadonlyMap<string, string> | undefined): HashMap | null {
  if (headers === undefined || headers.size === 0) return null;
  const map = HashMap.create();
  for (const [k, v] of headers) map.put(k, v)?.close();
  return map;
}

function cleartextPolicy(): string | null {
  try {
    using pm = app().getPackageManager();
    const pkg = app().getPackageName();
    if (pm === null || pkg === null) return null;
    using info = pm.getApplicationInfo(pkg, PackageManager.GET_META_DATA);
    using meta = new PackageItemInfo(info).metaData;
    return meta?.getString("android.cleartextMedia") ?? null;
  } catch {
    return null;
  }
}

function javaExceptionName(error: unknown): string {
  if (error instanceof jni.JavaException) {
    const dot = error.name.lastIndexOf(".");
    return dot >= 0 ? error.name.slice(dot + 1) : error.name;
  }
  return error instanceof Error ? error.name : "Error";
}

function javaExceptionString(error: unknown): string {
  if (error instanceof jni.JavaException) {
    return error.message ? `${error.name}: ${error.message}` : error.name;
  }
  return error instanceof Error ? error.message : String(error);
}

interface PendingOp {
  resolve(): void;
  reject(err: PlatformError): void;
}

// The track identity follows its decoder through promotion. Released decoders may still have events queued.
class Track {
  readonly #player: AndroidAudioPlayer;
  readonly url: string;
  readonly headers: ReadonlyMap<string, string> | undefined;
  pending: PendingOp | null;
  mp: MediaPlayer | null = null;
  source: MediaHttp | null = null;
  #sourceFailCb: jni.Implementation<"java.lang.Runnable"> | null = null;
  #listeners: { close(): void }[] = [];
  connection = 0; // 0 local file, 1 HTTP, 2 HTTPS
  ready = false;
  linked = false;
  live = false;
  loading = false;
  percent = 0;
  position = 0;

  constructor(player: AndroidAudioPlayer, url: string, headers: ReadonlyMap<string, string> | undefined, pending: PendingOp | null) {
    this.#player = player;
    this.url = url;
    this.headers = headers;
    this.pending = pending;
  }

  operationError(err: unknown): PlatformError {
    if (err instanceof PlatformError) return err;
    const msg = this.headers === undefined || this.headers.size === 0 ? javaExceptionString(err) : "media operation failed";
    return new PlatformError("INTERNAL", msg);
  }

  answer(err?: PlatformError): void {
    const cb = this.pending;
    this.pending = null;
    if (cb === null) return;
    if (err === undefined) cb.resolve();
    else cb.reject(err);
  }

  release(): void {
    if (this.source !== null) {
      const src = this.source;
      this.source = null;
      try { src.setOnFailure(null); } catch {}
      try { src.close_(); } catch {}
      src.close();
    }
    this.#sourceFailCb?.close();
    this.#sourceFailCb = null;
    const mp = this.mp;
    if (mp === null) return;
    if (this.linked && this.#player.current !== this && this.#player.current.mp !== null) {
      try { this.#player.current.mp.setNextMediaPlayer(null); } catch {}
    }
    const listeners = this.#listeners;
    this.#listeners = [];
    if (!this.loading) {
      try { mp.release(); } catch {}
      mp.close();
    }
    if (listeners.length > 0) {
      // Defer closing listeners until after any in-flight onError callback returns to Java.
      queueMicrotask(() => { for (const l of listeners) l.close(); });
    }
    this.linked = this.ready = this.loading = false;
    this.mp = null;
  }

  fail(code: string, message: string): void {
    if (this.source !== null) {
      const fc = this.source.failureCode();
      if (fc !== null) {
        code = fc;
        message = this.source.failureMessage() ?? "";
      }
    }
    if (this === this.#player.current && this.pending === null) {
      this.#player.discard("INTERNAL");
      if (this.ready && this.mp !== null) {
        try { this.position = Math.max(this.position, this.mp.getCurrentPosition()); } catch {}
      }
      this.release();
      this.#player.output?.stop?.();
      this.#player.finish(`${code}:${message}`);
      return;
    }
    const wasReady = this.ready;
    this.release();
    if (this === this.#player.next) {
      if (wasReady && !this.#player.waiting) return; // retain only the request until completion
      this.#player.next = null;
      if (this.pending === null) this.#player.finish(`${code}:${message}`);
      else if (this.#player.waiting) this.#player.finish(null);
    }
    this.answer(parseError(`${code}:${message}`));
  }

  prepareFailed(err: unknown): void {
    const mapped = javaError(err, { "java.lang.SecurityException": "SYSTEM_POLICY" });
    if (this.connection === 1 && (mapped.code === "PERMISSION_DENIED" || mapped.code === "SYSTEM_POLICY")) {
      this.fail("SYSTEM_POLICY", MediaHttp.REFUSED);
    } else if (this.#player.output === null) {
      this.fail("INTERNAL", "cannot prepare audio");
    } else {
      const msg = `cannot prepare video (${javaExceptionName(err)})`;
      if (this.#player.output.decoderError) this.#player.output.decoderError(this.#player.videoContext, msg);
      else this.fail("INTERNAL", msg);
    }
  }

  prepare(): void {
    void this.#load().catch(err => {
      if (this.#player.closed || this.#player.error !== null || (this !== this.#player.current && this !== this.#player.next)) return;
      this.prepareFailed(err);
    });
  }

  async #load(): Promise<void> {
    if (this.#player.closed || this.#player.error !== null || (this !== this.#player.current && this !== this.#player.next)) return;
    let scheme: string | null;
    {
      using uri = Uri.parse(this.url);
      scheme = uri?.getScheme()?.toLowerCase() ?? null;
    }
    const http = scheme === "http";
    const network = http || scheme === "https";
    this.connection = http ? 1 : network ? 2 : 0;
    if (this.headers !== undefined && this.headers.size > 0) {
      if (!network) { this.fail("UNSUPPORTED_OPTION", "headers require a network URL"); return; }
      for (const key of this.headers.keys()) {
        const lower = key.toLowerCase();
        if (lower === "android-allow-cross-domain-redirect" || lower === "host") {
          this.fail("UNSUPPORTED_OPTION", "reserved media request option");
          return;
        }
      }
    }
    if (network) {
      const policy = http ? cleartextPolicy() : null;
      if (http && policy === null) {
        this.fail("SYSTEM_POLICY", MediaHttp.REFUSED);
        return;
      }
      let input: MediaHttp;
      {
        using headerMap = toJavaMap(this.headers);
        input = MediaHttp.create(this.url, policy, headerMap);
      }
      this.source = input;
      let connectErr: readonly [string, string] | null = null;
      try {
        await input.connect(0);
        if (input.live() && this.#player.output?.probe) {
          await this.#player.output.probe(this.url, this.headers ?? null, input);
        }
      } catch (err) {
        const fc = input.failureCode();
        if (fc !== null) {
          connectErr = [fc, input.failureMessage() ?? ""];
        } else {
          const mapped = javaError(err, {
            "java.lang.SecurityException": "SYSTEM_POLICY",
            "java.net.SocketTimeoutException": "TIMED_OUT",
          });
          if (mapped.code === "SYSTEM_POLICY") connectErr = ["SYSTEM_POLICY", MediaHttp.REFUSED];
          else if (mapped.code === "TIMED_OUT") connectErr = ["TIMED_OUT", "media request timed out"];
          else connectErr = ["INTERNAL", "media read failed"];
        }
      }
      if (this.source !== input) {
        // Cancelled during DNS or redirects.
        return;
      }
      if (connectErr !== null) {
        this.fail(connectErr[0], connectErr[1]);
        return;
      }
      const fc = input.failureCode();
      if (fc !== null) {
        this.fail(fc, input.failureMessage() ?? "");
        return;
      }
      this.live = input.live();
      if (input.encrypted()) this.connection = 2;
      const targetUrl = input.address() ?? this.url;
      if (this.connection === 2 && !this.live) {
        this.source = null;
        try { input.close_(); } catch {}
        input.close();
      } else {
        this.#sourceFailCb = Runnable.implement({
          run: () => {
            if (this.source !== input) return;
            const code = input.failureCode();
            if (code !== null) this.fail(code, input.failureMessage() ?? "");
          },
        }, 0);
        input.setOnFailure(this.#sourceFailCb);
      }
      await this.#decode(targetUrl);
    } else {
      await this.#decode(this.url);
    }
  }

  async #decode(targetUrl: string): Promise<void> {
    this.percent = this.connection === 0 ? 100 : 0;
    const localMp = MediaPlayer.create();
    this.mp = localMp;
    {
      using ab = AudioAttributes_Builder.create();
      ab.setUsage(AudioAttributes.USAGE_MEDIA)?.close();
      ab.setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)?.close();
      using attrs = ab.build();
      localMp.setAudioAttributes(attrs);
    }
    let effectiveHeaders: ReadonlyMap<string, string> | null = this.headers ?? null;
    if (this.source !== null) {
      localMp.setDataSourceMediaDataSource(this.source);
    } else if (this.connection === 2) {
      // Keep framework buffering and forbid further cross-domain redirects for both consumers.
      const merged = new Map<string, string>(this.headers);
      merged.set("android-allow-cross-domain-redirect", "0");
      effectiveHeaders = merged;
      this.loading = true;
      try {
        using uri = Uri.parse(targetUrl);
        if (uri === null) throw new Error("invalid media URI");
        using headerMap = toJavaMap(merged);
        await localMp.setDataSourceContextUriMap(application(), uri, headerMap);
      } catch (err) {
        if (this.#player.closed || (this !== this.#player.current && this !== this.#player.next) || this.mp !== localMp) {
          try { localMp.release(); } catch {}
          localMp.close();
          return;
        }
        this.loading = false;
        throw err;
      }
      if (this.#player.closed || (this !== this.#player.current && this !== this.#player.next) || this.mp !== localMp) {
        try { localMp.release(); } catch {}
        localMp.close();
        return;
      }
      this.loading = false;
    } else {
      this.loading = true;
      try {
        using uri = Uri.parse(targetUrl);
        const scheme = uri?.getScheme();
        if (scheme === "content" && uri !== null) {
          using headerMap = toJavaMap(this.headers);
          await localMp.setDataSourceContextUriMap(application(), uri, headerMap);
        } else {
          const path = scheme === "file" ? (uri?.getPath() ?? targetUrl) : targetUrl;
          await localMp.setDataSource(path);
        }
        if (this.#player.output?.probe) {
          await this.#player.output.probe(targetUrl, this.headers ?? null, null);
        }
      } catch (err) {
        if (this.#player.closed || (this !== this.#player.current && this !== this.#player.next) || this.mp !== localMp) {
          try { localMp.release(); } catch {}
          localMp.close();
          return;
        }
        this.loading = false;
        throw err;
      }
      if (this.#player.closed || (this !== this.#player.current && this !== this.#player.next) || this.mp !== localMp) {
        try { localMp.release(); } catch {}
        localMp.close();
        return;
      }
      this.loading = false;
    }
    this.#attach(localMp, targetUrl, effectiveHeaders);
  }

  #attach(localMp: MediaPlayer, targetUrl: string, fields: ReadonlyMap<string, string> | null): void {
    const output = this.#player.output;
    if (output !== null) output.attach(this.#player.videoContext, localMp, targetUrl, fields);

    const onBuf = MediaPlayer_OnBufferingUpdateListener.implement({
      onBufferingUpdate: (p, value) => {
        p?.close();
        if (this.mp === localMp) this.percent = value;
      },
    }, 0);
    // OnErrorListener runs on the main Looper only on fatal MediaPlayer errors and must return true so OnCompletion does not also fire.
    const onErr = OnErrorListenerClass.implement({
      onError: {
        arguments: ["android.media.MediaPlayer?", "int", "int"], return: "boolean", timeout: 5000, otherwise: true,
        call: (p, what, extra) => {
          p?.close();
          if (this.mp === localMp) {
            const message = `MediaPlayer error what=${what} extra=${extra}`;
            if (output?.decoderError) output.decoderError(this.#player.videoContext, message);
            else this.fail("INTERNAL", message);
          }
          return true;
        },
      },
    }).ref();
    const onComp = MediaPlayer_OnCompletionListener.implement({
      onCompletion: p => {
        p?.close();
        if (this.mp !== localMp || this !== this.#player.current || this.#player.waiting
          || this.#player.state !== "playing" || localMp.isPlaying()) return;
        const fc = this.source?.failureCode() ?? null;
        if (fc !== null) this.fail(fc, this.source!.failureMessage() ?? "");
        else if (output !== null && !output.receivedFrame()) {
          const msg = "MediaPlayer ended without video frames";
          if (output.decoderError) output.decoderError(this.#player.videoContext, msg);
          else this.fail("INTERNAL", msg);
        } else {
          this.#player.advance();
        }
      },
    }, 0).ref();
    const onPrep = MediaPlayer_OnPreparedListener.implement({
      onPrepared: p => {
        p?.close();
        if (this.mp !== localMp) return;
        const fc = this.source?.failureCode() ?? null;
        if (fc !== null) { this.fail(fc, this.source!.failureMessage() ?? ""); return; }
        if (output !== null) {
          if (output.pendingError?.() != null) return;
          try { output.prepared(localMp); } catch {
            const msg = "MediaPlayer cannot prepare a video track";
            if (output.decoderError) output.decoderError(this.#player.videoContext, msg);
            else this.fail("INTERNAL", msg);
            return;
          }
        }
        if (this === this.#player.next && !this.#player.waiting) {
          try {
            this.#player.current.mp!.setNextMediaPlayer(localMp);
            this.linked = true;
          } catch {
            this.fail("INTERNAL", "cannot queue next track");
            return;
          }
        }
        this.ready = true;
        if (this === this.#player.current && this.pending === null && this.#player.state === "playing") {
          try { this.#player.playSync(); } catch {
            this.fail("INTERNAL", "cannot restart stream");
          }
        }
        this.answer();
        if (this.#player.waiting) this.#player.advance();
      },
    }, 0).ref();

    this.#listeners.push(onBuf, onErr, onComp, onPrep);
    localMp.setOnBufferingUpdateListener(onBuf);
    localMp.setOnErrorListener(onErr);
    localMp.setOnCompletionListener(onComp);
    localMp.setOnPreparedListener(onPrep);
    localMp.prepareAsync();
  }
}

class AndroidAudioPlayer implements Contract.AudioPlayer, SessionOwner {
  readonly output: VideoOutput | null;
  readonly videoContext: VideoOutputContext;
  readonly #open = new AbortController();
  readonly #watchers = new Set<(state: string, error?: string) => void>();
  readonly #tracks = new Set<(track: number) => void>();
  readonly #commands = new Set<(command: "next" | "previous") => void>();
  readonly #pauseHook: () => void;

  closed = false;
  waiting = false;
  error: string | null = null;
  state = "paused";
  current: Track;
  next: Track | null = null;
  #track = 0;

  constructor(output: VideoOutput | null, url: string, headers: ReadonlyMap<string, string> | undefined, pending: PendingOp) {
    this.output = output;
    this.#pauseHook = () => { try { this.pauseSync(); } catch {} };
    this.current = new Track(this, url, headers, pending);
    this.videoContext = {
      isClosed: () => this.closed,
      isCurrentMp: mp => this.current.mp === mp,
      status: () => this.state,
      hasError: () => this.error !== null,
      isReady: () => this.current.ready,
      connection: () => this.current.connection,
      isLive: () => this.current.live,
      source: () => this.current.source,
      currentMp: () => this.current.mp,
      failCurrent: (code, message) => this.current.fail(code, message),
      pause: () => { try { this.pauseSync(); } catch {} },
      close: () => { void this.close(); },
    };
  }

  get hasError(): boolean { return this.error !== null; }
  get hasCommands(): boolean { return this.#commands.size > 0; }

  positionMs(): number {
    if (this.error === null && this.current.ready && this.current.mp !== null) {
      return this.current.mp.getCurrentPosition();
    }
    return Number(PlaybackState.PLAYBACK_POSITION_UNKNOWN);
  }

  onSystemPlay(): void { try { this.playSync(); } catch {} }
  onSystemPause(): void { try { this.pauseSync(); } catch {} }
  onSystemSeekTo(ms: number): void { try { this.seekSync(ms); } catch {} }
  onSystemCommand(command: "next" | "previous"): void {
    for (const cb of [...this.#commands]) cb(command);
  }

  #checkOpen(): void {
    if (this.closed) throw new PlatformError("HARDWARE_UNAVAILABLE", "audio player is closed");
  }

  tell(now: string): void {
    if (now === this.state) return;
    this.state = now;
    for (const w of [...this.#watchers]) w(this.state, this.error ?? undefined);
  }

  refreshSession(): void {
    updateSession(this);
  }

  finish(failure: string | null): void {
    this.waiting = false;
    this.error = failure;
    this.tell(failure === null ? "ended" : "failed");
    this.refreshSession();
    releaseMediaFocus(this.#pauseHook);
  }

  discard(code: string): void {
    if (this.next === null) return;
    const old = this.next;
    this.next = null;
    old.release();
    old.answer(parseError(`${code}:next track cancelled`));
  }

  // The framework can start the linked player before delivering the old one's completion.
  followHandoff(): void {
    if (this.next !== null && this.next.linked && this.state === "playing" && this.next.mp !== null && this.next.mp.isPlaying()) {
      this.advance();
    }
  }

  advance(): void {
    if (this.next === null) { this.finish(null); return; }
    this.waiting = true;
    if (this.next.mp === null && this.next.source === null && this.next.pending === null) {
      this.next.prepare(); // A previously ready decoder failed. Retry once, at the boundary.
      return;
    }
    if (!this.next.ready || this.state !== "playing") return;
    if (!this.next.linked) {
      try { this.next.mp!.start(); } catch {
        this.discard("INTERNAL");
        this.finish("INTERNAL:cannot start next track");
        return;
      }
    }
    const old = this.current;
    this.current = this.next;
    this.current.linked = false;
    this.next = null;
    this.waiting = false;
    old.release();
    this.#track++;
    clearSessionMetadata(this);
    this.refreshSession();
    for (const w of [...this.#tracks]) w(this.#track);
  }

  playSync(): void {
    this.#checkOpen();
    if (this.error !== null) throw parseError(this.error);
    const pending = this.output?.pendingError?.() ?? null;
    if (pending !== null) throw parseError(pending);
    try {
      this.followHandoff();
      if (!requestMediaFocus(this.#pauseHook)) {
        releaseMediaFocus(this.#pauseHook);
        throw new PlatformError("SYSTEM_POLICY", "Android gave the audio focus to another app (a call, for example)");
      }
      if (this.waiting) {
        this.tell("playing");
        if (this.next !== null && this.next.ready) this.advance();
        else this.refreshSession();
        if (this.error !== null) throw parseError(this.error);
        return;
      }
      if (this.state === "ended" && this.current.live) {
        this.current.release();
        this.current.position = 0;
        this.tell("playing");
        this.current.prepare();
        return;
      }
      if (!this.current.ready || this.current.mp === null) { this.tell("playing"); return; }
      if (this.output === null) this.current.mp.start();
      else this.output.start(this.current.mp);
      this.tell("playing");
      this.refreshSession();
    } catch (err) {
      if (this.state !== "playing") releaseMediaFocus(this.#pauseHook);
      if (err instanceof PlatformError) throw err;
      const refusal = this.output?.refusal?.() ?? null;
      if (refusal !== null) throw parseError(`${refusal[0]}:${refusal[1]}`);
      throw this.current.operationError(err);
    }
  }

  pauseSync(): void {
    this.#checkOpen();
    try {
      this.followHandoff();
      if (this.error !== null) throw parseError(this.error);
      if (this.current.ready && this.current.mp !== null && this.current.mp.isPlaying()) this.current.mp.pause();
      if (this.state === "playing") this.tell("paused");
      this.refreshSession();
    } catch (err) {
      if (err instanceof PlatformError) throw err;
      throw this.current.operationError(err);
    }
  }

  seekSync(positionMs: number): void {
    this.#checkOpen();
    try {
      this.followHandoff();
      if (this.error !== null) throw parseError(this.error);
      if (this.current.live) {
        throw new PlatformError("UNSUPPORTED_OPTION", "Cannot seek in a stream. Open a new player at the desired time.");
      }
      if (this.current.mp !== null) {
        if (this.output === null) this.current.mp.seekTo(positionMs);
        else this.output.seek(this.current.mp, positionMs);
      }
      if (this.waiting) {
        this.waiting = false;
        if (this.next !== null && this.next.ready && this.current.mp !== null && this.next.mp !== null) {
          this.current.mp.setNextMediaPlayer(this.next.mp);
          this.next.linked = true;
        }
        if (this.state === "playing" && this.current.mp !== null) this.current.mp.start();
      }
      if (this.state === "ended") this.tell("paused");
      updateSession(this, positionMs);
    } catch (err) {
      if (err instanceof PlatformError) throw err;
      throw this.current.operationError(err);
    }
  }

  async play(): Promise<void> { this.playSync(); }
  async pause(): Promise<void> { this.pauseSync(); }

  async seek(seconds: number): Promise<void> {
    this.#checkOpen();
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new PlatformError("UNSUPPORTED_OPTION", "seek position must be a non-negative finite number");
    }
    this.seekSync(Math.round(seconds * 1000));
  }

  #snapshot(): readonly [number, number, number, number, number] {
    this.#checkOpen();
    this.followHandoff();
    const t = this.current;
    const duration = t.live || !t.ready || t.mp === null ? -1 : t.mp.getDuration();
    if (t.ready && t.mp !== null) t.position = Math.max(0, t.mp.getCurrentPosition());
    const buffered = Math.trunc(Math.max(0, duration) * t.percent / 100);
    const scheme = t.source !== null && t.source.encrypted() ? 2 : t.connection;
    return [t.position, duration, buffered, this.#track, scheme];
  }

  connection(): { encrypted: boolean } | null {
    const scheme = this.#snapshot()[4];
    return scheme === 0 ? null : { encrypted: scheme === 2 };
  }

  async progress(): Promise<Contract.AudioProgress> {
    const [position, duration, buffered, track] = this.#snapshot();
    return { position: position / 1000, duration: duration < 0 ? null : duration / 1000, buffered: buffered / 1000, track };
  }

  async setNext(source: string | MediaRequest | null): Promise<void> {
    this.#checkOpen();
    if (this.error !== null) throw new PlatformError("INTERNAL", "playback failed");
    const request = source === null ? undefined : mediaRequest(source);
    this.followHandoff();
    this.discard("USER_CANCELLED");
    if (request === undefined) {
      if (this.waiting) this.finish(null);
      return;
    }
    return new Promise<void>((resolve, reject) => {
      this.next = new Track(this, request.url, request.headers, { resolve, reject });
      this.next.prepare();
    });
  }

  tracks(options?: { signal?: AbortSignal }): Feed<number> {
    return latest<number>(async (emit, signal, end) => {
      this.#checkOpen();
      const cb = (track: number) => { if (!signal.aborted) emit(track); };
      this.#tracks.add(cb);
      this.#open.signal.addEventListener("abort", end, { once: true, signal });
      signal.addEventListener("abort", () => { this.#tracks.delete(cb); }, { once: true });
      cb(this.#track);
    }, options?.signal);
  }

  commands(options?: { signal?: AbortSignal }): Feed<Contract.PlaybackCommand> {
    if (this.closed) return queued<Contract.PlaybackCommand>(async () => { this.#checkOpen(); }, options?.signal);
    const cb = (command: "next" | "previous") => { feed.push(command); };
    const closeFeed = () => { void feed.close(); };
    const feed: EventFeed<Contract.PlaybackCommand> = queuedFeed(() => {
      this.#open.signal.removeEventListener("abort", closeFeed);
      if (this.#commands.delete(cb) && !this.closed) this.refreshSession();
    }, { discardOnClose: true, signal: options?.signal });
    if (!feed.closed) {
      this.#commands.add(cb);
      this.refreshSession();
      this.#open.signal.addEventListener("abort", closeFeed, { once: true });
    }
    return feed;
  }

  async setNowPlaying(metadata: Contract.NowPlaying | null): Promise<void> {
    this.#checkOpen();
    setSessionMetadata(this, metadata);
  }

  status(options?: { signal?: AbortSignal }): Feed<PlaybackStatus> {
    return latest<PlaybackStatus>(async (emit, signal, end) => {
      this.#checkOpen();
      const cb = (state: string, error?: string) => { if (!signal.aborted) emit(statusOf(state, error)); };
      this.#watchers.add(cb);
      this.#open.signal.addEventListener("abort", end, { once: true, signal });
      signal.addEventListener("abort", () => { this.#watchers.delete(cb); }, { once: true });
      cb(this.state, this.error ?? undefined);
    }, options?.signal);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.#open.abort();
    this.#watchers.clear();
    this.#tracks.clear();
    this.#commands.clear();
    clearSession(this);
    releaseMediaFocus(this.#pauseHook);
    this.discard("HARDWARE_UNAVAILABLE");
    this.current.release();
    this.output?.close();
    this.current.answer(new PlatformError("HARDWARE_UNAVAILABLE", "player is closed"));
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

/** Opens a framework MediaPlayer with an optional picture output (used by @lapisui/video). */
export async function openPlayerWithOutput(source: string | MediaRequest, output: VideoOutput | null): Promise<Contract.AudioPlayer> {
  application();
  const { url, headers } = mediaRequest(source);
  const done = Promise.withResolvers<void>();
  const player = new AndroidAudioPlayer(output, url, headers, {
    resolve: done.resolve,
    reject(err) {
      if (!player.closed) {
        player.closed = true;
        output?.close();
      }
      done.reject(err);
    },
  });
  player.current.prepare();
  await done.promise;
  return player;
}

export const open: typeof Contract.open = source => openPlayerWithOutput(source, null);
