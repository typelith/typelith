// Desktop dialogs hand back paths. Keep each host's name and MIME rules.
import type * as Contract from "../contract.ts";
import { PlatformError, ownBytes, type Bytes } from "@lapisui/capability-types";
import { file, readStream, statSync } from "lith:fs";
import { readAtMost } from "./read-bytes.js";
import { Saves } from "./saved-file.js";

export function desktopFile(path: string, name: string, mimeType: string, writable: boolean, size: number | null,
  verify?: () => Promise<void>): Contract.PickedFile {
  const life = new AbortController();
  const saves = new Saves(path, name, () => { try { size = statSync(path).size; } catch { size = null; } });
  async function close(): Promise<void> {
    life.abort();
    await saves.close();
  }
  async function check(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (verify) { await verify(); signal.throwIfAborted(); }
  }
  async function openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Bytes>> {
    const signal = opts?.signal ? AbortSignal.any([life.signal, opts.signal]) : life.signal;
    await check(signal);
    return readStream(path).pipeThrough(new TransformStream<Uint8Array, Bytes>({
      transform(chunk, controller) { controller.enqueue(ownBytes(chunk)); },
    }), { signal });
  }
  return {
    name, mimeType, get size() { return size; }, replay: "reopen",
    close, [Symbol.asyncDispose]: close, openStream,
    async asFile(): Promise<File | null> {
      await check(life.signal);
      return file(path);
    },
    async createWritable(): Promise<WritableStream<Uint8Array>> {
      await check(life.signal);
      if (!writable) throw new PlatformError("PERMISSION_DENIED", "the directory was opened for reading: openDirectory({ mode: \"readwrite\" })");
      return saves.create();
    },
    async readBytes(maxBytes: number, opts?: { signal?: AbortSignal }): Promise<Bytes> {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("Invalid byte limit");
      if (size !== null && size > maxBytes) throw new PlatformError("TOO_LARGE");
      return readAtMost(await openStream(opts), maxBytes);
    },
  };
}

export function selection(files: readonly Contract.PickedFile[]): Contract.FileSelection {
  async function close(): Promise<void> { await Promise.all(files.map(f => f.close())); }
  return { files, close, [Symbol.asyncDispose]: close };
}
