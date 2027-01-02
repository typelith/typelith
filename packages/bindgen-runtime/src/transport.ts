// SPDX-License-Identifier: MIT
// What the capability packages have in common: their error, and the contracts of what they hand out.
import { PlatformError, webError, type PlatformErrorCode, type UnsupportedMedia, type UserAction } from "@typelith/bindgen-runtime/error";
export { PlatformError, webError, type PlatformErrorCode, type UnsupportedMedia, type UserAction };

/** Structural contracts, the same in every package. */
export interface Lease extends AsyncDisposable {
  close(): Promise<void>;
}
export type Feed<T> = AsyncIterable<T> & Lease;
export interface Source {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number | null;
  readonly replay: "once" | "reopen";
  openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
}
