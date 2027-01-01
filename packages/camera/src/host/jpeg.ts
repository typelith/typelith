import type { Bytes, OwnedSource } from "@lapisui/capability-types";

export class JpegSource implements OwnedSource {
  readonly name = "capture.jpg";
  readonly mimeType = "image/jpeg";
  readonly size: number;
  readonly replay = "reopen" as const;
  readonly #bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.size = bytes.byteLength;
  }

  async openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Bytes>> {
    opts?.signal?.throwIfAborted();
    const data = this.#bytes;
    return new ReadableStream<Bytes>({
      start(controller) {
        controller.enqueue(new Uint8Array(data));
        controller.close();
      },
    });
  }
}
