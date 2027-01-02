import type * as Contract from "../../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";
import type { OwnedSource } from "@lapisui/capability-types";
import { openPcmStream } from "./unimplemented.js";

// MediaRecorder cannot provide the native real-time SPSC guarantees.
export { openPcmStream };

export const permission: typeof Contract.permission = {
  async get() {
    if (!globalThis.navigator?.permissions?.query) unsupported();
    try { return (await navigator.permissions.query({ name: "microphone" })).state; }
    catch (error) { throw webError(error); }
  },
  async request() {
    if (!globalThis.navigator?.mediaDevices?.getUserMedia) unsupported();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
      return "granted";
    } catch (error) {
      if (error instanceof Error && (error.name === "NotAllowedError" || error.name === "SecurityError")) return "denied";
      throw webError(error);
    }
  },
};

export async function record(options?: { mimeType?: string }): Promise<Contract.Recorder> {
  if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) unsupported();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(e => { throw webError(e); });
  const release = () => stream.getTracks().forEach(track => track.stop());
  try {
    const recorder = new MediaRecorder(stream, options);
    const chunks: Blob[] = [];
    let stopping: Promise<void> | undefined;
    let failure: PlatformError | undefined;
    const finished = new Promise<void>(resolve => {
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onerror = event => { failure = webError(event); };
      recorder.onstop = () => { release(); resolve(); };
    });
    recorder.start();
    async function drain() {
      if (recorder.state !== "inactive") {
        try { recorder.stop(); }
        catch (error) { release(); throw webError(error); }
      }
      await finished;
      if (failure) throw failure;
    }
    let result: Promise<OwnedSource> | undefined;
    async function save(): Promise<OwnedSource> {
      await (stopping ??= drain());
      const file = new Blob(chunks, { type: chunks[0]?.type || recorder.mimeType });
      chunks.length = 0;
      return {
        name: "recording", mimeType: file.type, size: file.size, replay: "reopen",
        async openStream(opts) { opts?.signal?.throwIfAborted(); return file.stream(); },
      };
    }
    let closed = false;
    async function close() {
      closed = true;
      try { await (result ?? (stopping ??= drain())); }
      finally { chunks.length = 0; }
    }
    return {
      async stop() {
        if (closed) throw new PlatformError("HARDWARE_UNAVAILABLE");
        return result ??= save();
      },
      close, [Symbol.asyncDispose]: close,
    };
  } catch (error) { release(); throw webError(error); }
}

permission satisfies typeof Contract.permission;
record satisfies typeof Contract.record;
openPcmStream satisfies typeof Contract.openPcmStream;
