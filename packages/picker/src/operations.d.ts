import type { OpenOptions, PickedFile, FileSelection, PickedDirectory, SaveOptions, SavedFile, MediaOptions, Source } from "./contract.ts";

export declare function openFile(opts?: OpenOptions): Promise<PickedFile | null>;
export declare function openFiles(opts?: OpenOptions): Promise<FileSelection | null>;
export declare function openDirectory(opts?: { mode?: "read" | "readwrite" }): Promise<PickedDirectory | null>;
export declare function saveFile(opts?: SaveOptions): Promise<SavedFile | null>;
export declare function exportFile(source: Source | Blob, opts?: SaveOptions): Promise<"written" | "submitted" | null>;
export declare function pickMedia(opts?: MediaOptions): Promise<FileSelection | null>;
