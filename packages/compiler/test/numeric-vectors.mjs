// Keep the words as integers until the actual observation, including both NaN signs.
const bytes = new DataView(new ArrayBuffer(8));
const bits = n => { bytes.setFloat64(0, n); return bytes.getBigUint64(0); };
export const value = w => { bytes.setBigUint64(0, w); return bytes.getFloat64(0); };
const positive = [
  ...[0, Number.MIN_VALUE, 0.5, 1.75, 33.875, 2147483647.75, 4294967295.75,
    Number.MAX_VALUE, Infinity].map(bits),
  ...[31, 32, 53, 63, 83, 84].flatMap(e => {
    const w = bits(2 ** e);
    return [w - 1n, w, w + 1n];
  }),
  ...[31, 32].flatMap(e => [bits(2 ** e - 1), bits(2 ** e + 1)]),
  0x7ff0000000000001n, 0x7ff8123456789abcn, 0x7fffffffffffffffn,
];
export const words = positive.flatMap(w => [w, w | (1n << 63n)]);

export const program = `
const raw = new ArrayBuffer(8);
const halves = new Uint32Array(raw);
const floats = new Float64Array(raw);
function observe(x: number): void {
  console.log(x | 0, x >>> 0, x & 255, x ^ 7, ~x, x << 3, x >> 3, x >>> 3, 1 << x, x === 0, x !== 0);
}
` + words.map(w => `halves[0] = ${Number(w & 0xffffffffn)}; halves[1] = ${Number(w >> 32n)}; observe(floats[0]!);`).join("\n");
