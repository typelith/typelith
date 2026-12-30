// Android only so far. iOS, macOS and Windows reject with NOT_IMPLEMENTED, as does saveToLibrary on Linux. /manage on Linux (no media
// store) and both entries on the Web reject with UNSUPPORTED_OS.
import type { Lease, OwnedSource, Source } from "@lapisui/capability-types";

/** Add only. Android 10+ needs no runtime grant.
 * Stream once into a pending item, publishing on success or removing on failure. */
export declare function saveToLibrary(source: Source, options?: { album?: string }): Promise<void>;

// /manage only
/** Limited access covers only the selection (Android 14+). */
export type MediaLibraryPermission = "prompt" | "denied" | "restricted" | "limited" | "granted";
export interface AssetInfo {
  readonly id: string;
  readonly kind: "image" | "video";
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly modifiedMs: number;
  readonly takenMs: number | null;
  /** Opaque content revision. On Android 10 this is limited to modification seconds and size. */
  readonly version: string;
  /** The companion film's id. Always null on Android, where a motion photo embeds its film in the same file. */
  readonly pairedVideo: string | null;
}
export interface MediaAsset extends OwnedSource, Lease {
  /** False when Android may redact location because ACCESS_MEDIA_LOCATION was not granted. */
  readonly original: boolean;
  /** Null for a non-seekable provider. Keep the asset open while reading the file. */
  asFile(): Promise<File | null>;
  readonly id: string;
}
export declare function getPermission(): Promise<MediaLibraryPermission>;
export declare function requestPermission(): Promise<MediaLibraryPermission>;
export declare function manageSelection(): Promise<MediaLibraryPermission>;
/** Visible images and videos, newest additions first. Pass next as after for another page (default 500). */
export declare function listAssets(options?: { after?: string; limit?: number }): Promise<{ items: readonly AssetInfo[]; next: string | null }>;
export declare function assetInfo(id: string): Promise<AssetInfo | null>;
export declare function openAsset(id: string): Promise<MediaAsset>;
/** Media that another application added: Android asks the user first, and keeping it rejects with USER_CANCELLED. */
export declare function deleteAsset(id: string): Promise<void>;
