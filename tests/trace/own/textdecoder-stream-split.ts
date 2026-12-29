// TextDecoder { stream: true }: however the bytes are split, the text is that of the whole; malformed bytes, a BOM and
// `fatal` behave as in Node at every split.
const units = (s: string): string => {
  let out = "";
  for (let i = 0; i < s.length; i++) out += (i === 0 ? "" : " ") + s.charCodeAt(i).toString(16);
  return out;
};
function decode(bytes: Uint8Array, size: number, fatal: boolean, ignoreBOM: boolean): string {
  const d = new TextDecoder("utf-8", { fatal, ignoreBOM });
  let out = "";
  try {
    for (let i = 0; i < bytes.length; i += size) out += d.decode(bytes.subarray(i, i + size), { stream: true });
    return units(out + d.decode());
  } catch (e) {
    // The decoder can be used again, and starts anew.
    return units(out) + " ! " + (e as Error).name + " " + units(d.decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x5a])));
  }
}
const samples: number[][] = [
  [0x61, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0x7a],
  [0xef, 0xbb, 0xbf, 0x61, 0xef, 0xbb, 0xbf, 0x62], [0xef, 0xbb, 0xbf], [0xef, 0xbb], [0xef, 0xbb, 0x61], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf],
  [0xe2, 0x82], [0xe2, 0x82, 0x61], [0xe2, 0xe2, 0x82, 0xac], [0xf0, 0x9f, 0x98], [0xf0, 0x9f, 0xc3, 0xa9], [0xf0, 0x9f, 0x98, 0xf0, 0x9f, 0x98, 0x80],
  [0x80, 0xbf, 0x80, 0xbf, 0x61], [0xc0, 0x80], [0xc1, 0xbf], [0xe0, 0x80, 0x80], [0xe0, 0x9f, 0xbf], [0xed, 0xa0, 0x80, 0xed, 0xb0, 0x80], [0xed, 0x9f, 0xbf],
  [0xf0, 0x80, 0x80, 0x80], [0xf4, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xff, 0xfe, 0x61], [0x61, 0xf8, 0x88, 0x80, 0x80, 0x80],
  [0xc3], [0x61, 0xc3], [0xc3, 0x61], [0xc3, 0xc3, 0xa9], [0xe2, 0x28, 0xa1], [0xf0, 0x28, 0x8c, 0xbc], [0xf0, 0x90, 0x28, 0xbc], [],
];
for (const sample of samples) {
  const bytes = new Uint8Array(sample);
  for (const fatal of [false, true]) for (const ignoreBOM of [false, true]) {
    const seen: string[] = [];
    for (let size = 1; size <= Math.max(1, bytes.length); size++) seen.push(decode(bytes, size, fatal, ignoreBOM));
    console.log(units(String.fromCharCode(...sample)) + " | " + (fatal ? "fatal " : "") + (ignoreBOM ? "ignoreBOM " : "") + "| " + (seen.every(s => s === seen[0]) ? seen[0] : seen.join(" / ")));
  }
}
// Every pair of bytes around the boundaries of the encoding, whole and split.
const edges = [0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xe1, 0xec, 0xed, 0xee, 0xef, 0xf0, 0xf1, 0xf3, 0xf4, 0xf5, 0xf7, 0xf8, 0xff];
let sum = 0;
let differ = 0;
for (const a of edges) for (const b of edges) for (const c of edges) for (const z of [0x41, 0x80, 0xc3]) {
  const bytes = new Uint8Array([a, b, c, z]);
  const whole = new TextDecoder().decode(bytes);
  for (let i = 0; i < whole.length; i++) sum = (sum * 31 + whole.charCodeAt(i)) % 1000000007;
  for (let size = 1; size < 4; size++) {
    const d = new TextDecoder();
    let out = "";
    for (let i = 0; i < 4; i += size) out += d.decode(bytes.subarray(i, i + size), { stream: true });
    if (out + d.decode() !== whole) differ++;
  }
}
console.log(sum, differ);
// Long text in pieces whose size divides no character.
const long = "naïve €5 😀 汉字 plain text\n".repeat(500);
const encoded = new TextEncoder().encode(long);
for (const size of [1, 7, 64, 1000, 4096, encoded.length]) for (const fatal of [false, true]) {
  const d = new TextDecoder("utf-8", { fatal });
  let out = "";
  for (let i = 0; i < encoded.length; i += size) out += d.decode(encoded.subarray(i, i + size), { stream: true });
  console.log(size, fatal, out + d.decode() === long);
}
// Empty pieces and a missing input between the pieces of a character; an offset into a buffer; an ArrayBuffer.
const d = new TextDecoder();
console.log(units(d.decode(new Uint8Array([0xe2]), { stream: true })), units(d.decode(new Uint8Array(0), { stream: true })), units(d.decode(undefined, { stream: true })));
console.log(units(d.decode(new Uint8Array([1, 0x82, 0xac, 0xc3, 2]).subarray(1, 4), { stream: true })), units(d.decode(new Uint8Array([0xa9]).buffer)));
