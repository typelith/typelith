// Strings of the program as bytes: WTF-8 (https://simonsapin.github.io/wtf-8/). The only implementation for the string tables of TIR and
// HIR, strings inside type tables, and hashes of strings. A JavaScript string is any sequence of UTF-16 code
// units, and a lone surrogate is valid (`"a\ud800b"`). Standard UTF-8 (TextEncoder / TextDecoder) replaces it by U+FFFD, which loses
// information and makes different strings equal. WTF-8 is the same as UTF-8 for well-formed strings, writes a lone surrogate as the 3 bytes
// of its code point (ED A0..BF xx), and a pair as 4 bytes. The scanner of the checker writes lone
// surrogates in the same form, and the patch forwards the bytes unchanged.

const utf8Encoder = new TextEncoder();

/** JS string to WTF-8. A well-formed string uses the platform's TextEncoder, one with lone surrogates is encoded unit by unit. */
export function encodeWtf8(text: string): Uint8Array {
  if (text.isWellFormed()) return utf8Encoder.encode(text);
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return new Uint8Array(out);
}

/**
 * WTF-8 bytes [start, end) to a JS string (keeps a BOM; can read views on a SharedArrayBuffer). A 3-byte sequence gives its code unit, so lone
 * surrogates come back as they were, and adjacent high and low ones (the CESU-8 form of strings that the checker concatenated) join to a pair.
 */
export function decodeWtf8(bytes: Uint8Array, start = 0, end = bytes.byteLength): string {
  let out = "";
  let i = start;
  while (i < end) {
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0) {
      const b1 = bytes[i++] ?? 0x80;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0) {
      const b1 = bytes[i++] ?? 0x80;
      const b2 = bytes[i++] ?? 0x80;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else {
      const b1 = bytes[i++] ?? 0x80;
      const b2 = bytes[i++] ?? 0x80;
      const b3 = bytes[i++] ?? 0x80;
      const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + ((cp >>> 10) & 0x3ff), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}
