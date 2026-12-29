import type { Bytes } from "./bytes.js";
import type { Source } from "./transport.js";

/** A Source that a capability hands out. */
export interface OwnedSource extends Source {
  openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Bytes>>;
}
