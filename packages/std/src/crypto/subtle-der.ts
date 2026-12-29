// The key containers of Web Crypto: SubjectPublicKeyInfo, PKCS#8 and the structures inside them (RFC 5280, 5208, 5915, 8410, 8017).
// Encoding only: no arithmetic on key material. Reads are views of the caller's bytes, so a private key is not copied here.
import { DOMException } from "../values/errors.js";

export function dataError(message: string): DOMException { return new DOMException(message, "DataError"); }
function malformed(): DOMException { return dataError("Invalid keyData"); }

const INTEGER = 0x02, BIT_STRING = 0x03, OCTET_STRING = 0x04, NULL = 0x05, OID = 0x06, SEQUENCE = 0x30;

/** Object identifiers, content octets in hex. */
export const OID_RSA = "2a864886f70d010101";
export const OID_EC = "2a8648ce3d0201";
export const OID_P256 = "2a8648ce3d030107";
export const OID_P384 = "2b81040022";
export const OID_ED25519 = "2b6570";

class Reader {
  #bytes: Uint8Array;
  #at = 0;
  constructor(bytes: Uint8Array) { this.#bytes = bytes; }
  get done(): boolean { return this.#at === this.#bytes.length; }
  next(tag: number): boolean { return !this.done && this.#bytes[this.#at] === tag; }
  /** The content of the next element, which must have `tag` and a minimal definite length. */
  read(tag: number): Uint8Array {
    const b = this.#bytes;
    if (!this.next(tag) || this.#at + 2 > b.length) throw malformed();
    let at = this.#at + 1;
    let length = b[at++]!;
    if (length >= 0x80) {
      const count = length & 0x7f;
      if (count === 0 || count > 3 || at + count > b.length) throw malformed();
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + b[at++]!;
      if (length < 0x80 || length < 2 ** (8 * (count - 1))) throw malformed();
    }
    if (at + length > b.length) throw malformed();
    this.#at = at + length;
    return b.subarray(at, at + length);
  }
  end(): void { if (!this.done) throw malformed(); }
}

/** An unsigned INTEGER without its sign octet. */
function unsigned(r: Reader): Uint8Array {
  const v = r.read(INTEGER);
  if (v.length === 0 || v[0]! >= 0x80 || (v.length > 1 && v[0] === 0 && v[1]! < 0x80)) throw malformed();
  return v[0] === 0 && v.length > 1 ? v.subarray(1) : v;
}

function bitString(r: Reader): Uint8Array {
  const v = r.read(BIT_STRING);
  if (v.length === 0 || v[0] !== 0) throw malformed();
  return v.subarray(1);
}

export interface KeyInfo {
  /** The algorithm OID and, for an EC key, its curve's; the parameters of RSA are NULL and Ed25519 has none. */
  readonly oid: string;
  readonly curve: string;
  readonly key: Uint8Array;
}

function algorithmOf(r: Reader): { oid: string; curve: string } {
  const a = new Reader(r.read(SEQUENCE));
  const oid = a.read(OID).toHex();
  let curve = "";
  if (a.next(OID)) curve = a.read(OID).toHex();
  else if (a.next(NULL) && a.read(NULL).length !== 0) throw malformed();
  a.end();
  return { oid, curve };
}

export function readSpki(bytes: Uint8Array): KeyInfo {
  const outer = new Reader(bytes);
  const r = new Reader(outer.read(SEQUENCE));
  outer.end();
  const { oid, curve } = algorithmOf(r);
  const key = bitString(r);
  r.end();
  return { oid, curve, key };
}

export function readPkcs8(bytes: Uint8Array): KeyInfo {
  const outer = new Reader(bytes);
  const r = new Reader(outer.read(SEQUENCE));
  outer.end();
  const version = unsigned(r);
  if (version.length !== 1 || version[0]! > 1) throw malformed();
  const { oid, curve } = algorithmOf(r);
  const key = r.read(OCTET_STRING);
  // attributes [0] and the public key [1] (RFC 5958) carry nothing the key itself does not
  if (r.next(0xa0)) r.read(0xa0);
  if (r.next(0x81)) r.read(0x81);
  r.end();
  return { oid, curve, key };
}

/** RFC 5915 ECPrivateKey: the scalar, and the point when present (empty otherwise). */
export function readEcPrivate(bytes: Uint8Array, curve: string): { d: Uint8Array; point: Uint8Array } {
  const outer = new Reader(bytes);
  const r = new Reader(outer.read(SEQUENCE));
  outer.end();
  const version = unsigned(r);
  if (version.length !== 1 || version[0] !== 1) throw malformed();
  const d = r.read(OCTET_STRING);
  if (r.next(0xa0)) {
    const named = new Reader(r.read(0xa0));
    if (named.read(OID).toHex() !== curve) throw malformed();
    named.end();
  }
  let point = new Uint8Array(0);
  if (r.next(0xa1)) {
    const wrapped = new Reader(r.read(0xa1));
    point = bitString(wrapped);
    wrapped.end();
  }
  r.end();
  return { d, point };
}

/** The octets inside the OCTET STRING of an RFC 8410 CurvePrivateKey. */
export function readCurvePrivate(bytes: Uint8Array): Uint8Array {
  const r = new Reader(bytes);
  const seed = r.read(OCTET_STRING);
  r.end();
  return seed;
}

/** The INTEGERs of an RSAPublicKey (n, e) or, behind version 0, an RSAPrivateKey (n, e, d, p, q, dp, dq, qi). */
export function readIntegers(bytes: Uint8Array, count: number): Uint8Array[] {
  const outer = new Reader(bytes);
  const r = new Reader(outer.read(SEQUENCE));
  outer.end();
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) out.push(unsigned(r));
  r.end();
  return out;
}

function header(tag: number, length: number): number[] {
  if (length < 0x80) return [tag, length];
  if (length < 0x100) return [tag, 0x81, length];
  if (length < 0x10000) return [tag, 0x82, length >> 8, length & 0xff];
  return [tag, 0x83, length >> 16, (length >> 8) & 0xff, length & 0xff];
}

/** One element; `lead` is the octet a BIT STRING (unused bits) or a positive INTEGER puts before its content. */
function element(tag: number, parts: readonly Uint8Array[], lead: boolean = false): Uint8Array {
  let length = lead ? 1 : 0;
  for (const p of parts) length += p.length;
  const head = header(tag, length);
  const out = new Uint8Array(head.length + length);
  out.set(head);
  let at = head.length + (lead ? 1 : 0);
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export function integer(value: Uint8Array): Uint8Array {
  let skip = 0;
  while (skip < value.length - 1 && value[skip] === 0) skip++;
  const v = value.subarray(skip);
  return element(INTEGER, [v], v.length === 0 || v[0]! >= 0x80);
}

export function sequence(parts: readonly Uint8Array[]): Uint8Array { return element(SEQUENCE, parts); }

function algorithmIdentifier(oid: string, curve: string): Uint8Array {
  const id = element(OID, [Uint8Array.fromHex(oid)]);
  if (oid === OID_RSA) return sequence([id, element(NULL, [])]);
  return sequence(curve === "" ? [id] : [id, element(OID, [Uint8Array.fromHex(curve)])]);
}

export function writeSpki(oid: string, curve: string, key: Uint8Array): Uint8Array {
  return sequence([algorithmIdentifier(oid, curve), element(BIT_STRING, [key], true)]);
}

export function writePkcs8(oid: string, curve: string, key: Uint8Array): Uint8Array {
  return sequence([integer(new Uint8Array(1)), algorithmIdentifier(oid, curve), element(OCTET_STRING, [key])]);
}

export function writeEcPrivate(d: Uint8Array, point: Uint8Array): Uint8Array {
  const one = new Uint8Array(1);
  one[0] = 1;
  return sequence([integer(one), element(OCTET_STRING, [d]), element(0xa1, [element(BIT_STRING, [point], true)])]);
}

export function writeCurvePrivate(seed: Uint8Array): Uint8Array { return element(OCTET_STRING, [seed]); }
