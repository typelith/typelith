import { ensurePermissions } from "@typelith/bindgen-android/resources";
// Android: @lapisui/audio/record (isolated RECORD_AUDIO module audio_record_android).
// Uses pure framework MediaRecorder for record(); openPcmStream is NOT_IMPLEMENTED
// because the optional real-time AAudio audio-rt SPSC micro-shard is not linked.
import type * as Contract from "../../contract.d.ts";
import { ownBytes, PlatformError, type Bytes, type OwnedSource, type PlatformErrorCode } from "@lapisui/capability-types";
import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../../gen/android-record.jni.gen.js";
import { Context, LapisAudio, LapisContext, LapisHost, installTransport } from "../../gen/android-record.gen.js";

const RECORD_AUDIO = "android.permission.RECORD_AUDIO";
const PERMISSION_GRANTED = 0;
const CHUNK_SIZE = 32768;

const applicationContext = androidApplication(createAndroidBinding(JNI_TABLE, installTransport), () => LapisContext.application());

function toError(code: string | undefined, message: string | undefined): PlatformError {
  const c: PlatformErrorCode = code === "PERMISSION_DENIED" || code === "HARDWARE_UNAVAILABLE"
    || code === "UNSUPPORTED_OPTION" || code === "UNSUPPORTED_OS" ? code : "INTERNAL";
  return new PlatformError(c, message ?? code);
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
    const path = this.#path;
    const signal = opts?.signal;
    let offset = 0n;
    return new ReadableStream<Bytes>({
      pull(controller) {
        if (signal?.aborted) {
          controller.error(signal.reason ?? new PlatformError("USER_CANCELLED", "stream aborted"));
          return;
        }
        const chunk = LapisAudio.readFileChunk(path, offset, CHUNK_SIZE);
        if (chunk === undefined || chunk.byteLength === 0) {
          controller.close();
          return;
        }
        offset += BigInt(chunk.byteLength);
        controller.enqueue(ownBytes(chunk));
      },
    });
  }
}

class AndroidAudioRecorder implements Contract.Recorder {
  #id: number;
  #stopped: Promise<OwnedSource> | undefined = undefined;
  #closed = false;

  constructor(id: number) {
    this.#id = id;
  }

  stop(): Promise<OwnedSource> {
    if (this.#closed) return Promise.reject(new PlatformError("HARDWARE_UNAVAILABLE", "recorder is closed"));
    if (this.#stopped !== undefined) return this.#stopped;
    const id = this.#id;
    this.#id = 0;
    this.#stopped = new Promise<OwnedSource>((resolve, reject) => {
      LapisAudio.stopRecording(id, (path, mime, size, errCode, errMsg) => {
        if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
        else if (path === undefined || path === "") reject(new PlatformError("INTERNAL", "missing recording output"));
        else resolve(new RecordingSource(path, mime ?? "audio/mp4", Number(size)));
      });
    });
    return this.#stopped;
  }

  /** Discards a recording that was not stopped. After stop() the file belongs to the returned Source. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const id = this.#id;
    this.#id = 0;
    if (id !== 0) LapisAudio.discardRecording(id);
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const microphonePermission: typeof Contract.microphonePermission = async () => {
  const app = applicationContext();
  if (app.checkSelfPermission(RECORD_AUDIO) === PERMISSION_GRANTED) return "granted";
  return LapisHost.permissionAsked(RECORD_AUDIO) ? "denied" : "prompt";
};

/** What LapisAudio.startRecording writes. */
const RECORDS = new Map<string, readonly string[]>([
  ["audio/mp4", ["mp4a.40.2", "aac"]],
  ["audio/3gpp", ["samr", "amr", "amr-nb"]],
  ["audio/ogg", ["opus"]],
]);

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
  const app = applicationContext();
  await ensurePermissions(app, (names, done) => LapisHost.requestRuntimePermissions(names, done), [RECORD_AUDIO], "record audio");
  let id: number;
  try { id = LapisAudio.startRecording(app, mimeType); }
  catch (error) { throw new PlatformError("HARDWARE_UNAVAILABLE", error); }
  return new AndroidAudioRecorder(id);
};

export const openPcmStream: typeof Contract.openPcmStream = async (options) => {
  if ((options.channels !== 1 && options.channels !== 2) || !Number.isFinite(options.sampleRate) || options.sampleRate <= 0) {
    throw new PlatformError("UNSUPPORTED_OPTION", "invalid PCM stream options");
  }
  throw new PlatformError("NOT_IMPLEMENTED", "real-time PCM capture");
};
