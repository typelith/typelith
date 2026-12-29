/** ISO/IEC 18004 Model 2. Table entries run from version 1 to 40, rows in L, M, Q, H order. */
const total = [
  26,44,70,100,134,172,196,242,292,346,404,466,532,581,655,733,815,901,991,1085,
  1156,1258,1364,1474,1588,1706,1828,1921,2051,2185,2323,2465,2611,2761,2876,3034,3196,3362,3532,3706,
];
const blocks = [
  [1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25],
  [1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49],
  [1,1,2,2,4,4,6,6,8,8,8,10,12,16,12,17,16,18,21,20,23,23,25,27,29,34,34,35,38,40,43,45,48,51,53,56,59,62,65,68],
  [1,1,2,4,4,4,5,6,8,8,11,11,16,16,18,16,19,21,25,25,25,34,30,32,35,37,40,42,45,48,51,54,57,60,63,66,70,74,77,81],
];
const parity = [
  [7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
  [10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28],
  [13,22,18,26,18,24,18,22,20,24,28,26,24,20,30,24,28,28,26,30,28,30,30,30,30,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
  [17,28,22,16,22,28,26,26,24,28,24,28,22,24,24,30,28,28,26,28,30,24,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
];
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

export interface QrOptions { errorCorrection?: 'L' | 'M' | 'Q' | 'H' }
interface Matrix { size: number; dark(x: number, y: number): boolean }

function multiply(a: number, b: number): number {
  let product = 0;
  while (b) {
    if (b & 1) product ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
    b >>= 1;
  }
  return product;
}

/** Divide each block by (x + 1)(x + 2)… over GF(256), then interleave data and remainders separately. */
function interleave(data: Uint8Array, count: number, degree: number): Uint8Array {
  const g = new Uint8Array(degree + 1);
  g[0] = 1;
  for (let i = 0, root = 1; i < degree; i++, root = multiply(root, 2)) {
    for (let j = i + 1; j > 0; j--) g[j] = g[j]! ^ multiply(root, g[j - 1]!);
  }
  const out = new Uint8Array(data.length + count * degree);
  const short = Math.floor(data.length / count), firstLong = count - data.length % count;
  let offset = 0;
  for (let b = 0; b < count; b++) {
    const len = short + (b < firstLong ? 0 : 1);
    const work = new Uint8Array(len + degree);
    for (let i = 0; i < len; i++) {
      const byte = data[offset++]!;
      out[i * count + b - (i === short ? firstLong : 0)] = byte;
      const factor = work[i]! ^ byte;
      for (let j = 1; j <= degree; j++) work[i + j] = work[i + j]! ^ multiply(factor, g[j]!);
    }
    for (let i = 0; i < degree; i++) out[data.length + i * count + b] = work[len + i]!;
  }
  return out;
}

function bch(value: number, bits: number, generator: number): number {
  let remainder = value;
  for (let i = 0; i < bits; i++) {
    remainder <<= 1;
    if (remainder & (1 << bits)) remainder ^= generator;
  }
  return (value << bits) | remainder;
}

function format(grid: Uint8Array, n: number, level: number, mask: number): void {
  const word = bch(((level ^ 1) << 3) | mask, 10, 0x537) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const bit = (word >> i) & 1;
    const a = i < 6 ? i : i + 1;
    grid[i < 8 ? a * n + 8 : 8 * n + (i === 8 ? 7 : 14 - i)] = bit;
    grid[i < 8 ? 8 * n + n - 1 - i : (n - 15 + i) * n + 8] = bit;
  }
}

/** 2 marks the cells still available for codewords and remainder bits. */
function patterns(v: number, n: number): Uint8Array {
  const grid = new Uint8Array(n * n).fill(2);
  for (let i = 0; i < n; i++) grid[i * n + 6] = grid[6 * n + i] = 1 - (i & 1);
  function square(cx: number, cy: number, radius: number): void {
    for (let y = Math.max(0, cy - radius); y <= Math.min(n - 1, cy + radius); y++) {
      for (let x = Math.max(0, cx - radius); x <= Math.min(n - 1, cx + radius); x++) {
        const d = Math.max(Math.abs(x - cx), Math.abs(y - cy));
        grid[y * n + x] = radius === 4 ? +(d !== 2 && d !== 4) : +(d !== 1);
      }
    }
  }
  square(3, 3, 4); square(n - 4, 3, 4); square(3, n - 4, 4);
  if (v > 1) {
    const intervals = Math.floor(v / 7) + 1;
    // Even spacing working back from the last centre, with a shorter first gap.
    const step = v === 32 ? 26 : 2 * (1 + Math.floor((n - 15) / (2 * intervals)));
    const centers = [6];
    for (let i = 0; i < intervals; i++) centers.push(n - 7 - i * step);
    for (const y of centers) for (const x of centers) {
      if ((x === 6 && (y === 6 || y === n - 7)) || (x === n - 7 && y === 6)) continue;
      square(x, y, 2);
    }
  }
  if (v >= 7) {
    const word = bch(v, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const x = n - 11 + i % 3, y = Math.floor(i / 3);
      grid[y * n + x] = grid[x * n + y] = (word >> i) & 1;
    }
  }
  grid[(n - 8) * n + 8] = 1;
  format(grid, n, 0, 0);
  return grid;
}

function invert(mask: number, x: number, y: number): boolean {
  const p = x * y;
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return p % 2 + p % 3 === 0;
    case 6: return (p % 2 + p % 3) % 2 === 0;
    default: return (p % 3 + (x + y) % 2) % 2 === 0;
  }
}

/** Long runs and finder-like 1:1:3:1:1 ratios. The light border counts only for the latter. */
function line(grid: Uint8Array, n: number, start: number, stride: number): number {
  const runs = [0];
  let score = 0, r = 0;
  for (let i = 0; i < n; i++) {
    if (grid[start + stride * i] !== (r & 1)) runs[++r] = 0;
    const length = runs[r]! + 1;
    runs[r] = length;
    if (length >= 5) score += length === 5 ? 3 : 1;
  }
  runs[0] = runs[0]! + n;
  if (r & 1) runs[++r] = 0;
  runs[r] = runs[r]! + n;
  for (let i = 1; i + 5 <= r; i += 2) {
    const w = runs[i]!;
    if (runs[i + 1] !== w || runs[i + 2] !== 3 * w || runs[i + 3] !== w || runs[i + 4] !== w) continue;
    const before = runs[i - 1]!, after = runs[i + 5]!;
    if (before >= 4 * w && after >= w) score += 40;
    if (after >= 4 * w && before >= w) score += 40;
  }
  return score;
}

function penalty(grid: Uint8Array, n: number): number {
  let score = 0, dark = 0;
  for (let y = 0; y < n; y++) {
    score += line(grid, n, y * n, 1) + line(grid, n, y, n);
    for (let x = 0; x < n; x++) {
      const i = y * n + x, bit = grid[i]!;
      dark += bit;
      if (x && y && grid[i - 1] === bit && grid[i - n] === bit && grid[i - n - 1] === bit) score += 3;
    }
  }
  return score + 10 * Math.floor(Math.abs(20 * dark - 10 * grid.length) / grid.length);
}

function place(words: Uint8Array, version: number, level: number): Matrix {
  const n = 17 + 4 * version, grid = patterns(version, n);
  const cells: number[] = [];
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let row = 0; row < n; row++) {
      const i = (up ? n - 1 - row : row) * n + right;
      if (grid[i] === 2) cells.push(i);
      if (grid[i - 1] === 2) cells.push(i - 1);
    }
  }
  let best = grid, lowest = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    format(grid, n, level, mask);
    for (let k = 0; k < cells.length; k++) {
      const i = cells[k]!, byte = k < words.length * 8 ? words[k >> 3]! : 0;
      grid[i] = ((byte >> (7 - k % 8)) & 1) ^ +invert(mask, i % n, Math.floor(i / n));
    }
    const score = penalty(grid, n);
    if (score < lowest) { lowest = score; best = grid.slice(); }
  }
  return { size: n, dark: (x, y) => x >= 0 && x < n && y >= 0 && y < n && best[y * n + x] === 1 };
}

/** The smallest single-segment symbol. Coordinates exclude the quiet zone. */
export function qrCode(text: string, options?: QrOptions): Matrix {
  const level = 'LMQH'.indexOf(options?.errorCorrection ?? 'M');
  const counts = blocks[level]!, degrees = parity[level]!;
  const capacity = (i: number): number => total[i]! - counts[i]! * degrees[i]!;
  const overflow = (): RangeError => new RangeError('QR code holds at most ' + (capacity(39) - 3) + ' bytes in byte mode');
  // Even version 40-L in numeric mode cannot hold more. Bound the UTF-8 allocation.
  if (text.length > 7089) throw overflow();
  let mode = 1;
  for (let i = 0; i < text.length; i++) {
    const value = alphabet.indexOf(text.charAt(i));
    if (value < 0) { mode = 4; break; }
    if (value >= 10) mode = 2;
  }
  const bytes = new TextEncoder().encode(text), length = bytes.length;
  const payload = mode === 1 ? Math.ceil(length * 10 / 3) : mode === 2 ? Math.ceil(length * 11 / 2) : length * 8;
  let room = 0, width = 0, v = 1;
  for (; v <= 40; v++) {
    const group = v < 10 ? 0 : v < 27 ? 1 : 2;
    width = mode === 4 ? (group === 0 ? 8 : 16) : (mode === 1 ? 10 : 9) + group * 2;
    room = capacity(v - 1);
    if (4 + width + payload <= room * 8) break;
  }
  if (v > 40) throw overflow();
  const data = new Uint8Array(room);
  let pos = 0;
  function put(value: number, bits: number): void {
    for (let i = bits - 1; i >= 0; i--, pos++) {
      if ((value >> i) & 1) data[pos >> 3] = data[pos >> 3]! | (128 >> (pos % 8));
    }
  }
  put(mode, 4);
  put(length, width);
  const groupSize = mode === 1 ? 3 : mode === 2 ? 2 : 1;
  for (let i = 0; i < length; i += groupSize) {
    const take = Math.min(groupSize, length - i);
    if (mode === 4) put(bytes[i]!, 8);
    else {
      let value = 0;
      for (let j = i; j < i + take; j++) value = value * (mode === 1 ? 10 : 45) + alphabet.indexOf(text.charAt(j));
      put(value, (mode === 1 ? 3 : 5) * take + 1);
    }
  }
  // Up to four zero terminator bits and zero alignment bits are already in data.
  for (let i = Math.ceil((pos + 4) / 8), pad = 0xec; i < room; i++, pad ^= 0xfd) data[i] = pad;
  return place(interleave(data, counts[v - 1]!, degrees[v - 1]!), v, level);
}
