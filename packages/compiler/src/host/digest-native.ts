// Native implementation of the host seam #digest: `lith:crypto` (packages/std/src/lith/crypto.ts, into ring through Crypto.sha256 of lith:internal:system).
import { hash, toHex } from "lith:crypto";

export function sha256Hex(data: Uint8Array): string {
  return toHex(hash("SHA-256", data));
}

export function sha1(data: Uint8Array): Uint8Array {
  return hash("SHA-1", data);
}
