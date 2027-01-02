// Android: @lapisui/audio/record over `jni` of `lith:ffi` (isolated RECORD_AUDIO permission, framework MediaRecorder, zero handwritten Java).
// openPcmStream is NOT_IMPLEMENTED because the optional real-time AAudio audio-rt SPSC micro-shard is not linked.
import type * as Contract from "../../contract.d.ts";
import { ownBytes, PlatformError, type Bytes, type OwnedSource } from "@lapisui/capability-types";
import { application, ensurePermissions, hasPermission, permissionAsked, requestPermissions } from "@typelith/bindgen-android/context";
import { readdirSync, readStream, statSync, unlinkSync } from "lith:fs";
import {
  Context, MediaRecorder, MediaRecorder_AudioEncoder, MediaRecorder_AudioSource, MediaRecorder_OutputFormat,
} from "../../gen/android-record.gen.js";

const RECORD_AUDIO = "android.permission.RECORD_AUDIO";
const CHUNK_SIZE = 32768;

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());
let nextRecId = 1;
let sweptRecordings = false;

/** A finished recording belongs to the Source the application got; no Source outlives the process, so an earlier run's go now. */
function sweepRecordings(dirPath: string): void {
  if (sweptRecordings) return;
  sweptRecordings = true;
  try {
    for (const name of readdirSync(dirPath)) {
      if (name.startsWith("lith-rec-")) {
        try { unlinkSync(`${dirPath}/${name}`); } catch {}
      }
    }
  } catch {}
}

class RecordingSource implements OwnedSource {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly replay = "reopen" as const;
  readonly #path: string;

  constructor(path: string, mimeType: string, size: number) {
    this.#path = path;
    this.mimeType = mimeType;
    this.size = size;
    const ext = mimeType === "audio/3gpp" ? ".3gp" : mimeType === "audio/ogg" ? ".ogg" : ".m4a";
    this.name = "recording" + ext;
  }

  async openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Bytes>> {
    opts?.signal?.throwIfAborted();
    const signal = opts?.signal;
    const reader = readStream(this.#path, { chunkSize: CHUNK_SIZE }).getReader();
    return new ReadableStream<Bytes>({
      async pull(controller) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          controller.error(signal.reason ?? new PlatformError("USER_CANCELLED", "stream aborted"));
          return;
        }
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(ownBytes(value));
      },
      cancel() { return reader.cancel(); },
    });
  }
}

class AndroidAudioRecorder implements Contract.Recorder {
  #mr: MediaRecorder | null;
  readonly #path: string;
  readonly #mime: string;
  #stopped: Promise<OwnedSource> | undefined = undefined;
  #closed = false;

  constructor(mr: MediaRecorder, path: string, mime: string) {
    this.#mr = mr;
    this.#path = path;
    this.#mime = mime;
  }

  stop(): Promise<OwnedSource> {
    if (this.#closed) return Promise.reject(new PlatformError("HARDWARE_UNAVAILABLE", "recorder is closed"));
    if (this.#stopped !== undefined) return this.#stopped;
    const mr = this.#mr;
    this.#mr = null;
    if (mr === null) return Promise.reject(new PlatformError("HARDWARE_UNAVAILABLE", "recorder is closed"));
    const path = this.#path, mime = this.#mime;
    this.#stopped = (async () => {
      try {
        await mr.stop();
      } catch (e) {
        try { await mr.release(); } catch {} finally { mr.close(); }
        try { unlinkSync(path); } catch {}
        throw new PlatformError("INTERNAL", e instanceof Error ? e.message : String(e));
      }
      try { await mr.release(); } catch {} finally { mr.close(); }
      const size = statSync(path).size;
      return new RecordingSource(path, mime, size);
    })();
    return this.#stopped;
  }

  /** Discards a recording that was not stopped. After stop() the file belongs to the returned Source. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const mr = this.#mr;
    this.#mr = null;
    if (mr === null) return;
    try { await mr.stop(); } catch {}
    try { await mr.release(); } catch {} finally { mr.close(); }
    try { unlinkSync(this.#path); } catch {}
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

function micState(): "prompt" | "granted" | "denied" {
  if (hasPermission(RECORD_AUDIO)) return "granted";
  return permissionAsked(RECORD_AUDIO) ? "denied" : "prompt";
}

export const permission: typeof Contract.permission = {
  async get() { return micState(); },
  async request() {
    if (micState() !== "granted") {
      await requestPermissions([RECORD_AUDIO], "request microphone permission");
    }
    return micState();
  },
};

/** What record() writes with MediaRecorder. */
const RECORDS = new Map<string, readonly string[]>([
  ["audio/mp4", ["mp4a.40.2", "aac"]],
  ["audio/3gpp", ["samr", "amr", "amr-nb"]],
  ["audio/ogg", ["opus"]],
]);

interface FormatSpec {
  readonly mime: string;
  readonly format: number;
  readonly encoder: number;
  readonly rate: number;
  readonly bits: number;
  readonly ext: string;
}

function formatSpec(requested: string | undefined): FormatSpec {
  if (requested === "audio/3gpp") {
    return { mime: "audio/3gpp", format: MediaRecorder_OutputFormat.THREE_GPP, encoder: MediaRecorder_AudioEncoder.AMR_NB, rate: 8000, bits: 12200, ext: ".3gp" }; // the only rate of AMR-NB, and its best bit rate
  }
  if (requested === "audio/ogg") {
    return { mime: "audio/ogg", format: MediaRecorder_OutputFormat.OGG, encoder: MediaRecorder_AudioEncoder.OPUS, rate: 48000, bits: 96000, ext: ".ogg" }; // Opus has no 44100
  }
  return { mime: "audio/mp4", format: MediaRecorder_OutputFormat.MPEG_4, encoder: MediaRecorder_AudioEncoder.AAC, rate: 44100, bits: 96000, ext: ".m4a" };
}

export const record: typeof Contract.record = async (options) => {
  const [mimeType, ...params] = options?.mimeType?.toLowerCase().split(";").map(s => s.trim()) ?? [];
  if (mimeType !== undefined) {
    const codecs = RECORDS.get(mimeType);
    if (codecs === undefined) throw new PlatformError("UNSUPPORTED_OPTION", "unsupported recording format " + mimeType);
    for (const param of params) {
      if (!/^codecs(?:\s*=|$)/.test(param)) continue;
      const match = /^codecs\s*=\s*(?:"([^"]*)"|([^\s"=]+))$/.exec(param);
      const codec = match?.[1] ?? match?.[2];
      if (codec === undefined || !codecs.includes(codec)) throw new PlatformError("UNSUPPORTED_OPTION", "unsupported recording codec for " + mimeType);
    }
  }
  await ensurePermissions([RECORD_AUDIO], "record audio");
  const spec = formatSpec(mimeType);
  using dir = app().getCacheDir();
  if (dir === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "missing cache directory");
  const dirPath = dir.getPath();
  sweepRecordings(dirPath);
  const outPath = `${dirPath}/lith-rec-${nextRecId++}${spec.ext}`;
  const mr = MediaRecorder.create();
  try {
    mr.setAudioSource(MediaRecorder_AudioSource.MIC);
    mr.setOutputFormat(spec.format);
    mr.setAudioEncoder(spec.encoder);
    mr.setAudioSamplingRate(spec.rate);
    mr.setAudioEncodingBitRate(spec.bits);
    mr.setOutputFile(outPath);
    await mr.prepare();
    await mr.start();
    return new AndroidAudioRecorder(mr, outPath, spec.mime);
  } catch (error) {
    try { await mr.release(); } catch {} finally { mr.close(); }
    try { unlinkSync(outPath); } catch {}
    throw new PlatformError("HARDWARE_UNAVAILABLE", error);
  }
};

export const openPcmStream: typeof Contract.openPcmStream = async (options) => {
  if ((options.channels !== 1 && options.channels !== 2) || !Number.isFinite(options.sampleRate) || options.sampleRate <= 0) {
    throw new PlatformError("UNSUPPORTED_OPTION", "invalid PCM stream options");
  }
  throw new PlatformError("NOT_IMPLEMENTED", "real-time PCM capture");
};
