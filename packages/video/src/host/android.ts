// Android: @lapisui/video over `jni` of `lith:ffi`.
// Metadata probing (MediaExtractor), HDR transfer refusals (API 29–35), playback rate, Activity lifecycle,
// and MediaPlayer listeners live in TypeScript; LapisVideo.java handles only the per-frame ImageReader -> LapisFrames sink.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { owned } from "./lifetime.js";
import { mediaRequest, PlatformError, type Feed, type MediaRequest, type Source } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";
import { openPlayerWithOutput, parseError, type VideoOutput, type VideoOutputContext } from "@lapisui/audio/android-runtime";
import { installFrames } from "@lapisui/camera/android-frames";
import { activity, application } from "@typelith/bindgen-android/context";
import { readdirSync, unlink, unlinkSync, writeStream } from "lith:fs";
import {
  Activity, Application, Application_ActivityLifecycleCallbacks, Build_VERSION, Context, File,
  HashMap, ImageFormat, LapisVideo, LapisVideo_FailCallback, MediaCodecInfo_CodecProfileLevel,
  MediaExtractor, MediaFormat, MediaHttp, MediaPlayer, MediaPlayer_OnVideoSizeChangedListener,
  MediaPlayer_TrackInfo, Uri,
} from "../gen/android.gen.js";

const YCBCR_P010 = 54; // ImageFormat.YCBCR_P010 (API 31; android.jar baseline is API 29)
const MEDIA_INFO_VIDEO_NOT_PLAYING = 805;

const OnInfoListenerClass = jni.find("android.media.MediaPlayer$OnInfoListener");
const LapisActivityClass = jni.find("lith.lapis.LapisActivity");
const lapisActivityResumed = LapisActivityClass.field("resumed", "boolean");
const classIsInstance = jni.find("java.lang.Class").method("isInstance", { arguments: ["java.lang.Object?"], return: "boolean" });

function isLapisActivity(obj: jni.JavaObject | null): boolean {
  if (obj === null) return false;
  using cls = LapisActivityClass.toObject();
  return classIsInstance(cls, obj);
}

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());
let appInstance: Application | undefined;
const androidApp = (): Application => appInstance ??= new Application(application().as("android.app.Application"));
let swept = false;

function temporary(): string {
  using dir = app().getCacheDir();
  if (dir === null) throw new PlatformError("INTERNAL", "cannot stage video");
  if (!swept) { // no player outlives its process: what a killed one left goes now
    swept = true;
    try {
      const dirPath = dir.getPath();
      for (const name of readdirSync(dirPath)) {
        if (name.startsWith("video-") && name.endsWith(".tmp")) {
          try { unlinkSync(`${dirPath}/${name}`); } catch {}
        }
      }
    } catch {}
  }
  using tmp = File.createTempFile("video-", ".tmp", dir);
  return tmp.getPath();
}

function toJavaMap(headers: ReadonlyMap<string, string> | null): HashMap | null {
  if (headers === null || headers.size === 0) return null;
  const map = HashMap.create();
  for (const [k, v] of headers) map.put(k, v)?.close();
  return map;
}

interface TrackMeta {
  readonly turns: number;
  readonly standard: number;
  readonly range: number;
  readonly width: number;
  readonly height: number;
  readonly transfer: number;
  readonly bits: number;
}

function bitDepth(f: MediaFormat): number {
  const bits = f.getInteger("bit-depth", 0);
  if (bits !== 0) return bits;
  const profile = f.getInteger(MediaFormat.KEY_PROFILE, 0);
  const mime = f.getString(MediaFormat.KEY_MIME);
  if (mime === MediaFormat.MIMETYPE_VIDEO_HEVC) {
    if (profile === MediaCodecInfo_CodecProfileLevel.HEVCProfileMain10) return 10;
    if (profile === MediaCodecInfo_CodecProfileLevel.HEVCProfileMain) return 8;
  }
  if (mime === MediaFormat.MIMETYPE_VIDEO_AVC && (
    profile === MediaCodecInfo_CodecProfileLevel.AVCProfileBaseline
    || profile === MediaCodecInfo_CodecProfileLevel.AVCProfileConstrainedBaseline
    || profile === MediaCodecInfo_CodecProfileLevel.AVCProfileMain
    || profile === MediaCodecInfo_CodecProfileLevel.AVCProfileHigh
    || profile === MediaCodecInfo_CodecProfileLevel.AVCProfileConstrainedHigh
  )) return 8;
  return 0;
}

// TrackInfo often omits the format. MediaExtractor exposes colour even on API 29.
async function probeMetadata(url: string, headers: ReadonlyMap<string, string> | null, source: MediaHttp | null): Promise<TrackMeta | null> {
  using m = MediaExtractor.create();
  try {
    if (source !== null && source.live()) {
      using h = source.head();
      if (h !== null) await m.setDataSource(h);
    } else if (source !== null) {
      await m.setDataSource(source);
    } else {
      using uri = Uri.parse(url);
      if (uri === null) return null;
      using headerMap = toJavaMap(headers);
      await m.setDataSourceContextUriMap(application(), uri, headerMap);
    }
    const count = m.getTrackCount();
    for (let i = 0; i < count; i++) {
      using f = m.getTrackFormat(i);
      const mime = f.getString(MediaFormat.KEY_MIME);
      if (mime !== null && mime.startsWith("video/")) {
        return {
          turns: Math.trunc(f.getInteger(MediaFormat.KEY_ROTATION, 0) / 90),
          standard: f.getInteger(MediaFormat.KEY_COLOR_STANDARD, 0),
          range: f.getInteger(MediaFormat.KEY_COLOR_RANGE, 0),
          width: f.getInteger(MediaFormat.KEY_WIDTH, 0),
          height: f.getInteger(MediaFormat.KEY_HEIGHT, 0),
          transfer: f.getInteger(MediaFormat.KEY_COLOR_TRANSFER, 0),
          bits: bitDepth(f),
        };
      }
    }
  } catch { /* Live streams may have no retrievable metadata. */ }
  finally {
    try { m.release(); } catch {}
  }
  return null;
}

let nextGeneration = 1;

export class AndroidVideoOutput implements VideoOutput {
  readonly generation = nextGeneration++;
  readonly #muted: boolean;
  readonly #onSize: () => void;
  #ctx: VideoOutputContext | null = null;
  #sink: LapisVideo | null = null;
  #failCb: jni.Implementation<"lith.lapis.LapisVideo$FailCallback"> | null = null;
  #lifecycleCb: jni.Implementation<"android.app.Application$ActivityLifecycleCallbacks"> | null = null;
  #mpListeners: { close(): void }[] = [];
  #initial: TrackMeta | null = null;
  #displayWidth = 0;
  #displayHeight = 0;
  #width = 0;
  #height = 0;
  #transfer = 0;
  #rate = 1;
  #applied = 1;
  #foreground = false;
  #closed = false;
  #checkTimer: ReturnType<typeof setTimeout> | undefined = undefined;

  constructor(muted: boolean, onSize: () => void) {
    this.#muted = muted;
    this.#onSize = onSize;
  }

  get slot(): number { return this.#sink?.slot() ?? 0; }
  get displayWidth(): number { return this.#displayWidth; }
  get displayHeight(): number { return this.#displayHeight; }

  #clearCheckTimer(): void {
    if (this.#checkTimer !== undefined) {
      clearTimeout(this.#checkTimer);
      this.#checkTimer = undefined;
    }
  }

  #scheduleCheckPicture(): void {
    this.#clearCheckTimer();
    this.#checkTimer = setTimeout(() => {
      this.#checkTimer = undefined;
      const ctx = this.#ctx, sink = this.#sink;
      if (this.#closed || ctx === null || sink === null || ctx.isClosed() || sink.failure() !== null
        || sink.receivedFrame() || !ctx.isReady() || ctx.status() !== "playing") return;
      const mp = ctx.currentMp();
      if (mp !== null && new MediaPlayer(mp).getCurrentPosition() > 0) {
        sink.fail("MediaPlayer produced no video frames");
      } else {
        this.#scheduleCheckPicture(); // still buffering
      }
    }, 5000);
  }

  async probe(url: string, headers: ReadonlyMap<string, string> | null, input: jni.Instance<"lith.lapis.MediaHttp"> | null): Promise<void> {
    if (input !== null) {
      const src = new MediaHttp(input);
      if (src.live()) {
        this.#initial = await probeMetadata(url, headers, src);
      } else {
        using copy = src.copy();
        try { this.#initial = await probeMetadata(url, headers, copy); }
        finally { copy?.close_(); }
      }
    } else {
      this.#initial = await probeMetadata(url, headers, null);
    }
  }

  #resolveAndBind(mp: jni.Instance<"android.media.MediaPlayer">, meta: TrackMeta | null, probing: boolean): boolean {
    let format = ImageFormat.YUV_420_888;
    let turns = 0, standard = 0, range = 0;
    if (meta !== null) {
      turns = meta.turns;
      standard = meta.standard;
      range = meta.range;
      if (meta.width !== 0) this.#width = meta.width;
      if (meta.height !== 0) this.#height = meta.height;
      if (meta.transfer === MediaFormat.COLOR_TRANSFER_ST2084 || this.#transfer === 0) this.#transfer = meta.transfer;
      const trc = this.#transfer;
      const bits = meta.bits;
      if (trc === MediaFormat.COLOR_TRANSFER_ST2084
        || (trc === MediaFormat.COLOR_TRANSFER_HLG && bits === 10 && Build_VERSION.SDK_INT < 31)) {
        throw new Error("unsupported HDR transfer");
      }
      if (Build_VERSION.SDK_INT >= 31 && (bits === 10 || (bits === 0 && trc === MediaFormat.COLOR_TRANSFER_HLG))) {
        format = YCBCR_P010;
      }
    }
    return this.#sink!.bind(mp, format, turns, standard, range, this.#width, this.#height, this.#transfer, probing);
  }

  attach(ctx: VideoOutputContext, mp: jni.Instance<"android.media.MediaPlayer">, url: string, headers: ReadonlyMap<string, string> | null): void {
    const vmp = new MediaPlayer(mp);
    if (this.#ctx === null) {
      this.#ctx = ctx;
      const rawAct = activity();
      if (rawAct === null) throw new Error("window is closed");
      using act = new Activity(rawAct);
      if (act.isFinishing()) throw new Error("window is closed");
      this.#foreground = isLapisActivity(rawAct) ? lapisActivityResumed.get(rawAct.as("lith.lapis.LapisActivity")) : true;
      // ActivityLifecycleCallbacks runs on MAIN: all void + timeout: 0.
      this.#lifecycleCb = Application_ActivityLifecycleCallbacks.implement({
        onActivityCreated: (a, b) => { a?.close(); b?.close(); },
        onActivityStarted: a => { a?.close(); },
        onActivityResumed: a => {
          using actRef = a;
          if (isLapisActivity(actRef)) this.#foreground = true;
        },
        onActivityPaused: a => {
          using actRef = a;
          if (isLapisActivity(actRef)) {
            this.#foreground = false;
            if (ctx.isReady()) ctx.pause();
          }
        },
        onActivityStopped: a => { a?.close(); },
        onActivitySaveInstanceState: (a, b) => { a?.close(); b?.close(); },
        onActivityDestroyed: a => {
          using actRef = a;
          if (actRef !== null && isLapisActivity(actRef) && new Activity(actRef).isFinishing()) ctx.close();
        },
      }, 0);
      androidApp().registerActivityLifecycleCallbacks(this.#lifecycleCb);
      this.#failCb = LapisVideo_FailCallback.implement({
        onFailure: msg => {
          if (this.#closed || ctx.isClosed() || ctx.hasError()) return;
          const ref = this.refusal();
          if (ref === null) ctx.failCurrent("INTERNAL", msg ?? "video frame failure");
          else ctx.failCurrent(ref[0], ref[1]);
        },
      }, 0);
      this.#sink = LapisVideo.create(this.#failCb);
    } else {
      this.#applied = 1;
      this.#sink!.reattach(mp);
    }

    const oldListeners = this.#mpListeners;
    this.#mpListeners = [];
    if (oldListeners.length > 0) queueMicrotask(() => { for (const l of oldListeners) l.close(); });

    const sizeCb = MediaPlayer_OnVideoSizeChangedListener.implement({
      onVideoSizeChanged: (p, w, h) => {
        p?.close();
        if (!ctx.isCurrentMp(mp)) return;
        this.#displayWidth = w;
        this.#displayHeight = h;
        this.#onSize();
      },
    }, 0);
    // OnInfoListener runs on MAIN only for occasional state infos (buffering/rendering/805); returns false (not handled).
    const infoCb = OnInfoListenerClass.implement({
      onInfo: {
        arguments: ["android.media.MediaPlayer?", "int", "int"], return: "boolean", timeout: 2000, otherwise: false,
        call: (p, what, extra) => {
          p?.close();
          if (what === MEDIA_INFO_VIDEO_NOT_PLAYING && ctx.isCurrentMp(mp)) {
            this.#sink?.fail(`MediaPlayer info what=${what} extra=${extra}`);
          }
          return false;
        },
      },
    });
    this.#mpListeners.push(sizeCb, infoCb);
    vmp.setOnVideoSizeChangedListener(sizeCb);
    vmp.setOnInfoListener(infoCb);

    if (this.#muted) vmp.setVolume(0, 0);

    if (ctx.connection() === 0 || ctx.isLive()) {
      this.#resolveAndBind(mp, this.#initial, false);
    } else {
      // Prepare in parallel with the probe; LapisVideo holds frames in pending while probing so a surface switch never invalidates a borrowed buffer.
      const rawSource = ctx.source();
      const sourceCopy = rawSource !== null ? new MediaHttp(rawSource).copy() : null;
      this.#sink!.bind(mp, ImageFormat.YUV_420_888, 0, 0, 0, 0, 0, 0, true);
      void this.#probeLater(ctx, mp, url, headers, sourceCopy);
    }
  }

  async #probeLater(
    ctx: VideoOutputContext,
    mp: jni.Instance<"android.media.MediaPlayer">,
    url: string,
    headers: ReadonlyMap<string, string> | null,
    sourceCopy: MediaHttp | null,
  ): Promise<void> {
    let track: TrackMeta | null = null;
    try {
      track = await probeMetadata(url, headers, sourceCopy);
    } finally {
      if (sourceCopy !== null) {
        try { sourceCopy.close_(); } catch {}
        sourceCopy.close();
      }
    }
    if (this.#closed || ctx.isClosed() || !ctx.isCurrentMp(mp) || this.#sink === null) return;
    const wasReceived = this.#sink.receivedFrame();
    const redraw = wasReceived && ctx.isReady() && ctx.status() === "paused";
    let replaced: boolean;
    try {
      replaced = this.#resolveAndBind(mp, track, false);
    } catch {
      this.#sink.finishProbe();
      this.#sink.fail("unsupported video surface");
      return;
    }
    if (replaced) {
      if (wasReceived && ctx.status() === "playing") this.#scheduleCheckPicture();
      if (redraw) this.seek(mp, new MediaPlayer(mp).getCurrentPosition());
      if (ctx.status() === "ended") this.#sink.fail("MediaPlayer ended before surface change");
    }
  }

  prepared(mp: jni.Instance<"android.media.MediaPlayer">): void {
    const vmp = new MediaPlayer(mp);
    this.#displayWidth = vmp.getVideoWidth();
    this.#displayHeight = vmp.getVideoHeight();
    const tracks = vmp.getTrackInfo();
    let hasVideo = false;
    if (tracks !== null) {
      for (const t of tracks) {
        if (t === null) continue;
        using ti = t;
        if (ti.getTrackType() === MediaPlayer_TrackInfo.MEDIA_TRACK_TYPE_VIDEO) hasVideo = true;
      }
    }
    if (!hasVideo) throw new Error("no video track");
  }

  start(mp: jni.Instance<"android.media.MediaPlayer">): void {
    if (!this.#foreground) throw new Error("video requires a foreground activity");
    const vmp = new MediaPlayer(mp);
    if (this.#rate === this.#applied) {
      vmp.start();
    } else {
      using params = vmp.getPlaybackParams();
      using next = params.setSpeed(this.#rate);
      vmp.setPlaybackParams(next ?? params);
      this.#applied = this.#rate;
    }
    if (!this.receivedFrame()) this.#scheduleCheckPicture();
  }

  setRate(rate: number): void {
    const ctx = this.#ctx;
    if (this.#closed || ctx === null || ctx.isClosed()) throw new PlatformError("HARDWARE_UNAVAILABLE", "player is closed");
    if (ctx.hasError()) throw new PlatformError("INTERNAL", "playback failed");
    const mp = ctx.currentMp();
    if (mp === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "player is closed");
    try {
      // Setting non-zero speed also starts a paused MediaPlayer.
      if (ctx.isReady() && ctx.status() === "playing") {
        const vmp = new MediaPlayer(mp);
        using params = vmp.getPlaybackParams();
        using next = params.setSpeed(rate);
        vmp.setPlaybackParams(next ?? params);
        this.#applied = rate;
      }
      this.#rate = rate;
    } catch {
      throw new PlatformError("UNSUPPORTED_OPTION", "unsupported playback speed");
    }
  }

  receivedFrame(): boolean { return this.#sink?.receivedFrame() ?? false; }

  seek(mp: jni.Instance<"android.media.MediaPlayer">, ms: number): void {
    new MediaPlayer(mp).seekTo(ms, MediaPlayer.SEEK_CLOSEST);
  }

  refusal(): readonly [string, string] | null {
    const trc = this.#sink?.transfer() || this.#transfer;
    const shown = this.#sink?.shownFrame() ?? false;
    const pq = trc === MediaFormat.COLOR_TRANSFER_ST2084;
    if (!pq && (shown || trc !== MediaFormat.COLOR_TRANSFER_HLG)) return null;
    const w = this.#sink?.width() || this.#width;
    const h = this.#sink?.height() || this.#height;
    return [
      `UNSUPPORTED_OPTION\ttransfer\t\t\t\t${pq ? "pq" : "hlg"}\t${w}\t${h}`,
      pq ? "HDR (PQ) video is not supported" : "HDR (HLG) video is not supported",
    ];
  }

  pendingError(): string | null {
    const failMsg = this.#sink?.failure() ?? null;
    if (failMsg === null) return null;
    const rawSrc = this.#ctx?.source() ?? null;
    if (rawSrc !== null) {
      const src = new MediaHttp(rawSrc);
      const fc = src.failureCode();
      if (fc !== null) return `${fc}:${src.failureMessage() ?? ""}`;
    }
    const ref = this.refusal();
    return ref === null ? `INTERNAL:${failMsg}` : `${ref[0]}:${ref[1]}`;
  }

  decoderError(ctx: VideoOutputContext, message: string): void {
    if (this.#sink === null) ctx.failCurrent("INTERNAL", message);
    else this.#sink.fail(message);
  }

  stop(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#clearCheckTimer();
    if (this.#lifecycleCb !== null) {
      try { androidApp().unregisterActivityLifecycleCallbacks(this.#lifecycleCb); } catch {}
      const cb = this.#lifecycleCb;
      this.#lifecycleCb = null;
      queueMicrotask(() => cb.close());
    }
    const listeners = this.#mpListeners;
    this.#mpListeners = [];
    if (listeners.length > 0) queueMicrotask(() => { for (const l of listeners) l.close(); });
    this.#sink?.stop();
  }

  close(): void {
    this.stop();
    if (this.#sink !== null) {
      this.#sink.close_();
      this.#sink.close();
      this.#sink = null;
    }
    if (this.#failCb !== null) {
      const cb = this.#failCb;
      this.#failCb = null;
      queueMicrotask(() => cb.close());
    }
  }
}

export const open: typeof Contract.open = async (source, options = {}) => {
  application();
  if (!installFrames()) throw new PlatformError("INTERNAL", "missing video frame sink");
  let path: string | undefined;
  const openSignal = new AbortController();
  const listeners = new Set<(value: Contract.VideoPresentation) => void>();
  let player: Awaited<ReturnType<typeof openPlayerWithOutput>>;
  const output = new AndroidVideoOutput(options.muted ?? false, () => {
    if (!openSignal.signal.aborted && listeners.size > 0) {
      const value = currentPresentation();
      for (const listener of listeners) listener(value);
    }
  });
  try {
    if (source && typeof source !== "string" && typeof (source as { openStream?: unknown }).openStream === "function") {
      path = temporary();
      // MediaPlayer needs random access. Spool once to a private cache file.
      await (await (source as Source).openStream()).pipeTo(writeStream(path));
      source = path;
    }
    player = await openPlayerWithOutput(source as string | MediaRequest, output);
  } catch (e) {
    if (path) await unlink(path);
    throw e;
  }
  function check(): void {
    if (openSignal.signal.aborted) throw new PlatformError("HARDWARE_UNAVAILABLE", "video player is closed");
  }
  async function close(): Promise<void> {
    if (openSignal.signal.aborted) return;
    openSignal.abort();
    listeners.clear();
    try { await player.close(); } finally {
      if (path) await unlink(path);
    }
  }
  function currentPresentation(): Contract.VideoPresentation {
    check();
    const slot = output.slot;
    if (slot <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE");
    return {
      kind: "texture",
      slot: "ExternalTextureSlot",
      id: String(slot),
      generation: output.generation,
      width: output.displayWidth,
      height: output.displayHeight,
    };
  }
  try {
    if (options.autoplay) await player.play();
  } catch (e) { await close(); throw e; }
  return owned({
    close, [Symbol.asyncDispose]: close,
    play: () => player.play(),
    pause: () => player.pause(),
    seek: seconds => player.seek(seconds),
    status: opts => player.status(opts),
    connection: () => player.connection(),
    async progress() {
      const { position, duration, buffered } = await player.progress();
      return { position, duration, buffered };
    },
    async setRate(rate) {
      check();
      if (!Number.isFinite(rate) || rate <= 0) throw new PlatformError("UNSUPPORTED_OPTION");
      output.setRate(rate);
    },
    presentation(opts): Feed<Contract.VideoPresentation> {
      return latest<Contract.VideoPresentation>(async (emit, signal, end) => {
        const now = currentPresentation();
        const cb = (value: Contract.VideoPresentation) => { if (!signal.aborted) emit(value); };
        listeners.add(cb);
        openSignal.signal.addEventListener("abort", end, { once: true, signal });
        signal.addEventListener("abort", () => { listeners.delete(cb); }, { once: true });
        emit(now);
      }, opts?.signal);
    },
    async enterPictureInPicture() { check(); throw new PlatformError("NOT_IMPLEMENTED", "picture in picture"); },
    async exitPictureInPicture() { check(); throw new PlatformError("NOT_IMPLEMENTED", "picture in picture"); },
  }, close, currentPresentation);
};
