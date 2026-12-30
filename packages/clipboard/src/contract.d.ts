import type { Bytes } from "@lapisui/capability-types";

export interface ClipboardWriteOptions {
  sensitive?: boolean;
  localOnly?: boolean;
  expiresInMs?: number;
}
export interface ClipboardContent {
  text?: string;
  html?: string;
  imagePng?: Uint8Array;
  url?: string;
}
export interface ClipboardReceipt {
  sensitive: boolean;
  localOnly: boolean;
  expiresInMs: number | null;
}

export declare function has(kind: "text" | "html" | "image" | "url"): Promise<boolean | null>;
export declare function readText(): Promise<string>;
export declare function readHtml(): Promise<string | null>;
export declare function readImagePng(): Promise<Bytes | null>;
export declare function writeText(text: string, opts?: ClipboardWriteOptions): Promise<ClipboardReceipt>;
/** A browser has one plain text: `url` travels as it, and `text` together with `url` is UNSUPPORTED_OPTION there. */
export declare function write(content: ClipboardContent, opts?: ClipboardWriteOptions): Promise<ClipboardReceipt>;
export declare function clear(): Promise<void>;
