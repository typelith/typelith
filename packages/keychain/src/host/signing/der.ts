import { PlatformError, type Bytes } from "@lapisui/capability-types";

/** P-256 uses only short DER lengths. A leading zero is mandatory exactly when the magnitude has its high bit set. */
export function rawSignature(der: Uint8Array): Bytes {
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) throw new PlatformError("CORRUPT");
  const out = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    if (der[at++] !== 2) throw new PlatformError("CORRUPT");
    let n = der[at++]!;
    if (!n || n > 33 || at + n > der.length || der[at]! >= 128) throw new PlatformError("CORRUPT");
    if (der[at] === 0) {
      if (n === 1 || der[at + 1]! < 128) throw new PlatformError("CORRUPT");
      at++;
      n--;
    }
    if (n > 32) throw new PlatformError("CORRUPT");
    out.set(der.subarray(at, at + n), end - n);
    at += n;
  }
  if (at !== der.length) throw new PlatformError("CORRUPT");
  return out;
}
