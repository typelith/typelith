// Android: @lapisui/nfc over NfcAdapter.enableReaderMode + IsoDep off UI thread.
// Reports readingAvailable() === false and typed HARDWARE_UNAVAILABLE when NFC hardware is absent or disabled.
import type * as Contract from "../contract.d.ts";
import { ownBytes, PlatformError, type Bytes, type PlatformErrorCode } from "@lapisui/capability-types";
import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../gen/android.jni.gen.js";
import { Context, LapisContext, LapisNfc, installTransport } from "../gen/android.gen.js";
import { decodeNdefFrame, encodeNdefMessage } from "./android-map.js";

const applicationContext = androidApplication(createAndroidBinding(JNI_TABLE, installTransport), () => LapisContext.application());

function toError(code: string | undefined, message: string | undefined): PlatformError {
  const c: PlatformErrorCode = code === "HARDWARE_UNAVAILABLE" || code === "SYSTEM_POLICY"
    || code === "UNSUPPORTED_OPTION" || code === "USER_CANCELLED" || code === "PERMISSION_DENIED"
    ? code : "INTERNAL";
  return new PlatformError(c, message ?? code);
}

class AndroidNfcTag implements Contract.NfcTag {
  readonly serialNumber: string;
  #sessionId: number;

  constructor(sessionId: number, serialNumber: string) {
    this.#sessionId = sessionId;
    this.serialNumber = serialNumber;
  }

  async readNdef(): Promise<readonly Contract.NdefRecord[]> {
    if (this.#sessionId <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE", "NFC tag session is closed");
    const id = this.#sessionId;
    const frame = await new Promise<Uint8Array>((resolve, reject) => {
      LapisNfc.readNdef(id, (data, errCode, errMsg) => {
        if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
        else resolve(data ?? new Uint8Array(0));
      });
    });
    return decodeNdefFrame(frame);
  }

  async transceive(command: Uint8Array): Promise<Bytes> {
    if (this.#sessionId <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE", "NFC tag session is closed");
    const id = this.#sessionId;
    return await new Promise<Bytes>((resolve, reject) => {
      LapisNfc.transceive(id, command, (data, errCode, errMsg) => {
        if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
        else resolve(data === undefined ? new Uint8Array(0) : ownBytes(data));
      });
    });
  }

  async close(): Promise<void> {
    if (this.#sessionId <= 0) return;
    const id = this.#sessionId;
    this.#sessionId = 0;
    LapisNfc.closeSession(id);
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const readingAvailable: typeof Contract.readingAvailable = async () => {
  return LapisNfc.readingAvailable(applicationContext());
};

export const openSession: typeof Contract.openSession = async (options) => {
  if (options.signal?.aborted) throw new PlatformError("USER_CANCELLED", "NFC session aborted");
  const app = applicationContext();
  if (!LapisNfc.readingAvailable(app)) {
    throw new PlatformError("HARDWARE_UNAVAILABLE", "NFC adapter is unavailable or disabled");
  }
  return await new Promise<Contract.NfcTag>((resolve, reject) => {
    let settled = false;
    let pendingId = -1;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (pendingId > 0) LapisNfc.closeSession(pendingId);
      reject(new PlatformError("USER_CANCELLED", "NFC session aborted"));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    pendingId = LapisNfc.openSession(app, options.technology, (sessionId, serial, errCode, errMsg) => {
      if (settled) {
        if (sessionId > 0) LapisNfc.closeSession(sessionId);
        return;
      }
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
      else if (sessionId <= 0) reject(new PlatformError("HARDWARE_UNAVAILABLE", "failed to start NFC reader mode"));
      else resolve(new AndroidNfcTag(sessionId, serial ?? ""));
    });
  });
};

export const writeNdef: typeof Contract.writeNdef = async (records, signal) => {
  if (signal?.aborted) throw new PlatformError("USER_CANCELLED", "NFC write aborted");
  const app = applicationContext();
  if (!LapisNfc.readingAvailable(app)) {
    throw new PlatformError("HARDWARE_UNAVAILABLE", "NFC adapter is unavailable or disabled");
  }
  const encoded = encodeNdefMessage(records);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let pendingId = -1;
    const onAbort = () => {
      if (settled || (pendingId > 0 && !LapisNfc.cancelWrite(pendingId))) return; // the tag is being written: what comes of it is the answer
      settled = true;
      reject(new PlatformError("USER_CANCELLED", "NFC write aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    pendingId = LapisNfc.writeNdef(app, encoded, (errCode, errMsg) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
      else resolve();
    });
  });
};
