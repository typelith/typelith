import type { Lease, Source } from "@lapisui/capability-types";

export interface SharePayload {
  title?: string;
  text?: string;
  url?: string;
  /** NOT_IMPLEMENTED on Windows. */
  files?: readonly (Source | File)[];
  anchor?: { x: number; y: number; width: number; height: number };
  /** Where there is no share sheet, the draft of a mail. On Linux there never is one: without this canShare() is false, also without a payload,
   * and prepare() and share() reject with UNSUPPORTED_OPTION. Where there is a sheet it changes nothing. */
  fallback?: "email";
}
export interface PreparedShare extends Lease { readonly prepared: true }
export interface ShareResult {
  status: "submitted" | "completed" | "cancelled" | "indeterminate";
  channel: "sheet" | "email" | "web";
  target: string | null;
}

export declare function canShare(payload?: SharePayload): boolean;
export declare function prepare(payload: SharePayload): Promise<PreparedShare>;
export declare function share(payloadOrPrepared: SharePayload | PreparedShare): Promise<ShareResult>;
