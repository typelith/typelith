import type { Bytes, Lease, OwnedSource, Source } from "@lapisui/capability-types";
export type { Lease, Source } from "@lapisui/capability-types";

export interface PickedFile extends OwnedSource, Lease {
  readBytes(maxBytes: number, opts?: { signal?: AbortSignal }): Promise<Bytes>;
  /** Null for a streaming-only provider. Keep the lease open while reading the file or its slices. */
  asFile(): Promise<File | null>;
  /** Saves to the file the user picked: its content is replaced when the returned stream closes. After abort(), a failure, or when this lease
   * closes first, the file is as it was. On Android a provider may fail at that too: the error then names the file that keeps the earlier content. Each save takes a new stream. PERMISSION_DENIED: the user may not write the file, it came from a
   * directory not opened with `mode: "readwrite"`, or from pickMedia on Android. UNSUPPORTED_OS: a browser that cannot save to a picked file. */
  createWritable(): Promise<WritableStream<Uint8Array>>;
}
export interface FileSelection extends Lease {
  readonly files: readonly PickedFile[];
}
export interface DirectoryEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: "file" | "directory";
}
/** A symbolic link or junction is an entry only when it leads to somewhere inside the directory the user picked, and not to a directory
 *  that holds it; what leads elsewhere is not listed and cannot be opened. */
export interface PickedDirectory extends Lease {
  entries(): AsyncIterable<DirectoryEntry>;
  openFile(id: string): Promise<PickedFile>;
  openDirectory(id: string): Promise<PickedDirectory>;
}
export interface SavedFile extends Lease {
  readonly name: string;
  readonly writable: WritableStream<Uint8Array>;
}
/** Windows filters by extension: a MIME type given without any stands for those it knows, and if it knows none, no filter is set. */
export interface FileType {
  description?: string;
  accept: Record<string, string[]>;
}
export interface OpenOptions { multiple?: boolean; types?: FileType[] }
export interface SaveOptions { suggestedName?: string; types?: FileType[] }
export interface MediaOptions { mediaTypes?: ("image" | "video" | "audio")[]; maxItems?: number }
export type Input = Source | Blob;

export type * from "./operations.d.ts";
