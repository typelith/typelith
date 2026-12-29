/** `bytes` as lower-case hex, two digits per byte (Node's `Buffer.from(bytes).toString("hex")`). */
export function toHex(bytes: Uint8Array): string {
  return bytes.toHex();
}

export function hexValue(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  return -1;
}

export function hexEncoder(): Transformer<Uint8Array, string> {
  return { transform(chunk, c) { if (chunk.length) c.enqueue(toHex(chunk)); } };
}

export function hexDecoder(): Transformer<string, Uint8Array> {
  let high = -1;
  return {
    transform(chunk, c) {
      const n = (chunk.length + (high < 0 ? 0 : 1)) >> 1;
      const bytes = new Uint8Array(n);
      let at = 0;
      for (let i = 0; i < chunk.length; i++) {
        const digit = hexValue(chunk.charCodeAt(i));
        if (digit < 0) throw new SyntaxError("Invalid hex digit");
        if (high < 0) high = digit;
        else {
          bytes[at++] = high * 16 + digit;
          high = -1;
        }
      }
      if (n) c.enqueue(bytes);
    },
    flush() { if (high >= 0) throw new SyntaxError("Odd hex length"); },
  };
}
