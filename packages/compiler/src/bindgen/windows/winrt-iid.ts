// WinRT interface identities. A non-generic interface / delegate carries its IID in a [Guid] attribute;
// an instantiation of a parameterized one (`IAsyncOperation<String>`, `IVector<StorageFile>`, `TypedEventHandler<A, B>`)
// has an IID computed from its type signature — the WinRT "pinterface" algorithm: a name-based (version 5) UUID, SHA-1
// over the 16 bytes of the WinRT pinterface namespace {11f47ad5-7b73-42c0-abae-878b1e16adee} followed by the UTF-8
// signature, the first 16 bytes read big-endian into Data1..Data4, version 5 in Data3's top nibble and the RFC 4122
// variant in Data4[0]. Signatures: `pinterface({piid};arg;…)`, `{iid}` (interface), `delegate({iid})`,
// `rc(Full.Name;<default interface>)`, `enum(Full.Name;i4|u4)`, `struct(Full.Name;field;…)`, `string`, `b1` `c2`
// `i1` `u1` `i2` `u2` `i4` `u4` `i8` `u8` `f4` `f8` `g16`, `cinterface(IInspectable)`. GUIDs are spelled lower case in braces.

import { sha1 } from "#digest";

const hex = (n: number, width: number): string => n.toString(16).padStart(width, "0");

/** `{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}` of the GUID's 16 bytes in RFC 4122 (big-endian) order. */
export function guidFromBytes(b: Uint8Array): string {
  let h = "";
  for (let i = 0; i < 16; i++) h += hex(b[i]!, 2);
  return `{${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}}`;
}

/** The `[Guid(u32, u16, u16, u8 × 8)]` attribute's arguments as a GUID string. */
export function guidFromParts(d1: number, d2: number, d3: number, d4: readonly number[]): string {
  return `{${hex(d1 >>> 0, 8)}-${hex(d2, 4)}-${hex(d3, 4)}-${hex(d4[0]!, 2)}${hex(d4[1]!, 2)}-${d4.slice(2, 8).map(x => hex(x, 2)).join("")}}`;
}

/** The 16 bytes of a GUID string in RFC 4122 order. */
export function guidBytes(guid: string): Uint8Array {
  const m = /^\{?([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})\}?$/.exec(guid);
  if (m === null) throw new RangeError(`not a GUID: ${guid}`);
  const h = m.slice(1).join("");
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The WinRT pinterface namespace. */
export const PINTERFACE_NAMESPACE = "{11f47ad5-7b73-42c0-abae-878b1e16adee}";

/** The IID of a parameterized-interface instantiation from its WinRT type signature. */
export function iidOfSignature(signature: string): string {
  const ns = guidBytes(PINTERFACE_NAMESPACE);
  const sig = new TextEncoder().encode(signature);
  const data = new Uint8Array(16 + sig.length);
  data.set(ns);
  data.set(sig, 16);
  const h = sha1(data).subarray(0, 16);
  const g = new Uint8Array(h);
  g[6] = (g[6]! & 0x0f) | 0x50; // version 5 (Data3's top nibble, big-endian)
  g[8] = (g[8]! & 0x3f) | 0x80; // RFC 4122 variant
  return guidFromBytes(g);
}
