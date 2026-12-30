import type { Bytes, Lease } from "@lapisui/capability-types";

// Implemented on Android and the Web; iOS, Windows and Linux reject with NOT_IMPLEMENTED, macOS has no NFC (UNSUPPORTED_OS).
// Android reader mode follows the foreground Activity. Web NFC exposes an NDEF snapshot, never raw ISO-DEP.
export interface NdefRecord {
  recordType: string;
  mediaType?: string;
  id?: string;
  encoding?: string;
  lang?: string;
  data: Bytes;
}
export interface NfcTag extends Lease {
  readonly serialNumber: string;
  readNdef(): Promise<readonly NdefRecord[]>;
  /** Native only. Android runs IsoDep.transceive off the UI thread. */
  transceive(command: Uint8Array): Promise<Bytes>;
}
export interface NfcSessionOptions {
  purpose: string;
  technology: "ndef" | "iso7816";
  signal?: AbortSignal;
}
/** Probe at runtime. Web reports API presence without prompting. */
export declare function readingAvailable(): Promise<boolean>;
/** Request reader permission from a user gesture. The caller closes the session on tag loss or suspension: neither is detected. Android: UNSUPPORTED_OPTION while another call of openSession or
 * writeNdef waits for its tap; the signal of that one ends it. */
export declare function openSession(options: NfcSessionOptions): Promise<NfcTag>;
/** A separate tap, not an assertion that the previous tag is still in range. */
/** Rejects with USER_CANCELLED only when nothing was written: on Android a write that has begun ends as it ends. */
export declare function writeNdef(records: readonly NdefRecord[], signal?: AbortSignal): Promise<void>;
