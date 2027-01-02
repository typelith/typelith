// Pure NDEF message binary encoder / decoder for Android @lapisui/nfc.
import type { NdefRecord } from "../contract.d.ts";
import { ownBytes, PlatformError } from "@lapisui/capability-types";

const TNF_EMPTY = 0x00;
const TNF_WELL_KNOWN = 0x01;
const TNF_MIME_MEDIA = 0x02;
const TNF_ABSOLUTE_URI = 0x03;
const TNF_EXTERNAL_TYPE = 0x04;
const TNF_UNKNOWN = 0x05;

/** The NFC Forum URI record's abbreviations: the payload's first byte is an index into this list (0 and reserved ones: none). */
const URI_PREFIXES = ["", "http://www.", "https://www.", "http://", "https://", "tel:", "mailto:", "ftp://anonymous:anonymous@", "ftp://ftp.",
  "ftps://", "sftp://", "smb://", "nfs://", "ftp://", "dav://", "news:", "telnet://", "imap:", "rtsp://", "urn:", "pop:", "sip:", "sips:",
  "tftp:", "btspp://", "btl2cap://", "btgoep://", "tcpobex://", "irdaobex://", "file://", "urn:epc:id:", "urn:epc:tag:", "urn:epc:pat:",
  "urn:epc:raw:", "urn:epc:", "urn:nfc:"];

const enc = new TextEncoder();
const dec = new TextDecoder();

function expandUri(payload: Uint8Array) {
  const prefix = enc.encode(URI_PREFIXES[payload[0] ?? 0] ?? "");
  const out = new Uint8Array(prefix.byteLength + Math.max(0, payload.byteLength - 1));
  out.set(prefix);
  out.set(payload.subarray(1), prefix.byteLength);
  return out;
}

/** Decodes a single NDEF record from its TNF, type, id and payload bytes. */
export function decodeNdefRecord(tnf: number, type: Uint8Array, id: Uint8Array, payload: Uint8Array): NdefRecord {
  const typeStr = dec.decode(type);
  const idStr = id.byteLength > 0 ? dec.decode(id) : undefined;
  if (tnf === TNF_WELL_KNOWN && typeStr === "T" && payload.byteLength >= 1) {
    const status = payload[0]!;
    const langLen = status & 0x3f;
    if (1 + langLen > payload.byteLength) throw new PlatformError("CORRUPT", "truncated NDEF text language");
    const encoding = (status & 0x80) !== 0 ? "utf-16" : "utf-8";
    const lang = dec.decode(payload.subarray(1, 1 + langLen));
    const data = payload.slice(1 + langLen);
    return { recordType: "text", encoding, lang, ...(idStr !== undefined ? { id: idStr } : {}), data };
  }
  if (tnf === TNF_WELL_KNOWN && typeStr === "U") {
    return { recordType: "url", ...(idStr !== undefined ? { id: idStr } : {}), data: expandUri(payload) };
  }
  if (tnf === TNF_MIME_MEDIA) {
    return { recordType: "mime", mediaType: typeStr, ...(idStr !== undefined ? { id: idStr } : {}), data: ownBytes(payload) };
  }
  if (tnf === TNF_ABSOLUTE_URI) {
    return { recordType: "absolute-url", ...(idStr !== undefined ? { id: idStr } : {}), data: new Uint8Array(type) }; // the URL is the record's type
  }
  if (tnf === TNF_EMPTY) {
    return { recordType: "empty", ...(idStr !== undefined ? { id: idStr } : {}), data: ownBytes(payload) };
  }
  return { recordType: typeStr || "unknown", ...(idStr !== undefined ? { id: idStr } : {}), data: ownBytes(payload) };
}

/** Decodes a binary-framed NDEF payload (u32 count + [u16 tnf, u32 tlen, type, u32 ilen, id, u32 plen, payload]). */
export function decodeNdefFrame(frame: Uint8Array): NdefRecord[] {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  let at = 0;
  if (frame.byteLength < 4) return [];
  const need = (n: number): void => {
    if (n > frame.byteLength - at) throw new PlatformError("CORRUPT", "truncated NDEF frame");
  };
  const count = view.getUint32(at, false); at += 4;
  const out: NdefRecord[] = [];
  for (let i = 0; i < count; i++) {
    need(6);
    const tnf = view.getUint16(at, false); at += 2;
    const tLen = view.getUint32(at, false); at += 4;
    need(tLen);
    const type = frame.subarray(at, at + tLen); at += tLen;
    need(4);
    const iLen = view.getUint32(at, false); at += 4;
    need(iLen);
    const id = frame.subarray(at, at + iLen); at += iLen;
    need(4);
    const pLen = view.getUint32(at, false); at += 4;
    need(pLen);
    const payload = frame.slice(at, at + pLen); at += pLen;
    out.push(decodeNdefRecord(tnf, type, id, payload));
  }
  return out;
}

/** Encodes NdefRecord[] into a standard NFC Forum NDEF message byte array (accepted by android.nfc.NdefMessage(byte[])). */
export function encodeNdefMessage(records: readonly NdefRecord[]): Uint8Array {
  if (records.length === 0) throw new PlatformError("UNSUPPORTED_OPTION", "NDEF message requires at least one record");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    let tnf: number;
    let typeBytes: Uint8Array;
    let payload: Uint8Array;
    if (r.recordType === "empty") {
      tnf = TNF_EMPTY; typeBytes = new Uint8Array(0); payload = new Uint8Array(0);
    } else if (r.recordType === "text") {
      tnf = TNF_WELL_KNOWN;
      typeBytes = enc.encode("T");
      const lang = enc.encode(r.lang ?? "en");
      if (lang.byteLength > 63) throw new PlatformError("UNSUPPORTED_OPTION", "NDEF text lang exceeds 63 bytes");
      const status = (r.encoding?.toLowerCase() === "utf-16" ? 0x80 : 0) | lang.byteLength;
      payload = new Uint8Array(1 + lang.byteLength + r.data.byteLength);
      payload[0] = status;
      payload.set(lang, 1);
      payload.set(r.data, 1 + lang.byteLength);
    } else if (r.recordType === "url") {
      tnf = TNF_WELL_KNOWN;
      typeBytes = enc.encode("U");
      payload = new Uint8Array(1 + r.data.byteLength);
      payload[0] = 0x00; // no prefix abbreviation
      payload.set(r.data, 1);
    } else if (r.recordType === "mime") {
      if (!r.mediaType) throw new PlatformError("UNSUPPORTED_OPTION", "NDEF mime record requires mediaType");
      tnf = TNF_MIME_MEDIA;
      typeBytes = enc.encode(r.mediaType);
      payload = r.data;
    } else if (r.recordType === "absolute-url") {
      tnf = TNF_ABSOLUTE_URI;
      typeBytes = r.data;
      payload = new Uint8Array(0);
    } else if (r.recordType.includes(":")) {
      tnf = TNF_EXTERNAL_TYPE;
      typeBytes = enc.encode(r.recordType);
      payload = r.data;
    } else {
      // another type would be written without its type, and read back as something else
      if (r.recordType !== "unknown") throw new PlatformError("UNSUPPORTED_OPTION", "unsupported NDEF record type " + r.recordType);
      tnf = TNF_UNKNOWN;
      typeBytes = new Uint8Array(0);
      payload = r.data;
    }
    const idBytes = r.id ? enc.encode(r.id) : new Uint8Array(0);
    if (typeBytes.byteLength > 255) throw new PlatformError("UNSUPPORTED_OPTION", "NDEF record type exceeds 255 bytes");
    if (idBytes.byteLength > 255) throw new PlatformError("UNSUPPORTED_OPTION", "NDEF record id exceeds 255 bytes");
    const shortRec = payload.byteLength < 256;
    const hasId = idBytes.byteLength > 0;
    let flags = tnf & 0x07;
    if (i === 0) flags |= 0x80; // MB
    if (i === records.length - 1) flags |= 0x40; // ME
    if (shortRec) flags |= 0x10; // SR
    if (hasId) flags |= 0x08; // IL
    const headerLen = 2 + (shortRec ? 1 : 4) + (hasId ? 1 : 0);
    const recBuf = new Uint8Array(headerLen + typeBytes.byteLength + idBytes.byteLength + payload.byteLength);
    let p = 0;
    recBuf[p++] = flags;
    recBuf[p++] = typeBytes.byteLength;
    if (shortRec) {
      recBuf[p++] = payload.byteLength;
    } else {
      new DataView(recBuf.buffer).setUint32(p, payload.byteLength, false);
      p += 4;
    }
    if (hasId) recBuf[p++] = idBytes.byteLength;
    recBuf.set(typeBytes, p); p += typeBytes.byteLength;
    recBuf.set(idBytes, p); p += idBytes.byteLength;
    recBuf.set(payload, p);
    chunks.push(recBuf);
    total += recBuf.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}
