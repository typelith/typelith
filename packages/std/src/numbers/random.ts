export function __formatUUID(h: string): string {
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}

export function integer(value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError("Integer out of range");
  return value;
}

/** Uniform over [min, max). One argument means [0, max). */
export function uniform(randomBytes: (size: number) => Uint8Array, min: number, max?: number): number {
  const upper = max === undefined ? min : max;
  const lower = max === undefined ? 0 : min;
  if (!Number.isSafeInteger(lower) || !Number.isSafeInteger(upper)) throw new RangeError("Expected safe integers");
  const span = integer(upper - lower, 1, 281474976710655);
  const limit = 281474976710656 - (281474976710656 % span);
  for (;;) {
    const bytes = randomBytes(6);
    let value = 0;
    for (let i = 0; i < 6; i++) value = value * 256 + bytes[i]!;
    if (value < limit) return lower + value % span;
  }
}

export function uuidv7(bytes: Uint8Array): string {
  let ms = Date.now();
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = (bytes[6]! & 15) | 112;
  bytes[8] = (bytes[8]! & 63) | 128;
  return __formatUUID(bytes.toHex());
}
