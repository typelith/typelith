import type { OpenOptions, FileSelection, PickedDirectory, SaveOptions, SavedFile, Input, MediaOptions } from "./contract.ts";

export declare function openFiles(opts?: OpenOptions): Promise<FileSelection>;
export declare function openDirectory(opts?: { mode?: "read" | "readwrite" }): Promise<PickedDirectory | null>;
export declare function saveFile(opts?: SaveOptions): Promise<SavedFile | null>;
export declare function exportFile(source: Input, opts?: SaveOptions): Promise<"written" | "submitted" | "cancelled">;
export declare function pickMedia(opts?: MediaOptions): Promise<FileSelection>;
