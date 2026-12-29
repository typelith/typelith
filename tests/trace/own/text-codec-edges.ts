// TextEncoder / TextDecoder edge cases over every string representation (ASCII, UTF-16, UTF-8 from TextDecoder):
// lone and paired surrogates at both ends, BOM, empty input, partial destinations, malformed UTF-8 in replacement and
// fatal mode, streaming across multi-byte sequences, offset views, and long inputs.
const encoder = new TextEncoder();
const decoder = new TextDecoder();
function sum(units: string): string {
  let h = 0;
  for (let i = 0; i < units.length; i++) h = (Math.imul(h, 31) + units.charCodeAt(i)) >>> 0;
  return units.length + ":" + h;
}
function bytesSum(b: Uint8Array, n: number): string {
  let h = 0;
  for (let i = 0; i < n; i++) h = (Math.imul(h, 31) + b[i]!) >>> 0;
  return n + ":" + h;
}
function dump(b: Uint8Array, n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += (i === 0 ? "" : ",") + b[i]!.toString(16);
  return s;
}
const bases = ["", "a", "é", "漢", "😀", "\ud800", "\udc00", "😀", "\ude00\ud83d", "﻿", "﻿x", "x\ud800", "\udfffx",
  "a\ud800𐀀b", "߿ࠀ￿", "ab漢😀é\ud800"];
// three representations of the same units: as written (ASCII / UTF-16), built by concatenation, and decoded from UTF-8
// (lone surrogates become U+FFFD there, so it is its own sample)
const samples: string[] = [];
for (const s of bases) {
  samples.push(s);
  let built = "";
  for (let i = 0; i < s.length; i++) built += String.fromCharCode(s.charCodeAt(i));
  samples.push(built);
  samples.push(decoder.decode(encoder.encode(s)));
}
for (const s of samples) {
  const encoded = encoder.encode(s);
  let line = sum(s) + " | " + dump(encoded, encoded.length) + " |";
  for (let n = 0; n <= encoded.length + 1; n++) {
    const backing = new ArrayBuffer(n + 2);
    const view = new Uint8Array(backing, 1, n);
    view.fill(0xaa);
    const r = encoder.encodeInto(s, view);
    line += " " + r.read + "/" + r.written + "=" + dump(view, r.written);
    const tail = new Uint8Array(backing);
    for (let i = 1 + r.written; i < n + 2; i++) if (tail[i] !== (i === 0 || i === n + 1 ? 0 : 0xaa)) line += "!";
  }
  console.log(line);
  console.log("  round", sum(decoder.decode(encoded)));
}

// decoding: well-formed, BOM handling and malformed sequences
const inputs: number[][] = [
  [], [0xef, 0xbb, 0xbf], [0xef, 0xbb, 0xbf, 0x61], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf], [0xef, 0xbb], [0x61, 0xef, 0xbb, 0xbf],
  [0xc0, 0x80], [0xc1, 0xbf], [0xe0, 0x80, 0x80], [0xe0, 0x9f, 0xbf], [0xed, 0xa0, 0x80], [0xed, 0xbf, 0xbf], [0xed, 0x9f, 0xbf],
  [0xf0, 0x80, 0x80, 0x80], [0xf0, 0x90, 0x80, 0x80], [0xf4, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80],
  [0xe2, 0x82], [0xe2, 0x82, 0x61], [0xf0, 0x9f, 0x98], [0x80], [0xbf, 0x80, 0x61], [0xff, 0xfe, 0x61], [0xc2],
  [0x61, 0xe2, 0x82, 0xac, 0xe2, 0x82], [0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80], [0xef, 0xbb, 0xbf, 0xc3],
];
for (const ignoreBOM of [false, true]) {
  const plain = new TextDecoder("utf-8", { ignoreBOM });
  const fatal = new TextDecoder("utf-8", { fatal: true, ignoreBOM });
  for (const input of inputs) {
    const bytes = new Uint8Array(input);
    let line = ignoreBOM + " [" + dump(bytes, bytes.length) + "] " + sum(plain.decode(bytes));
    try { line += " fatal " + sum(fatal.decode(bytes)); } catch (e) { line += " fatal throws " + (e instanceof TypeError); }
    // streaming one byte at a time (the per-byte decoder), then the flush
    let streamed = "";
    for (let i = 0; i < bytes.length; i++) streamed += plain.decode(bytes.subarray(i, i + 1), { stream: true });
    streamed += plain.decode();
    line += " stream " + sum(streamed);
    // the same bytes at an offset inside a larger buffer, through a DataView and an ArrayBuffer copy
    const big = new Uint8Array(bytes.length + 5);
    big.fill(0x7a);
    big.set(bytes, 3);
    line += " view " + sum(plain.decode(new DataView(big.buffer, 3, bytes.length)));
    line += " buf " + sum(plain.decode(bytes.slice().buffer));
    console.log(line);
  }
}
// a fatal decoder recovers after the throw
const strict = new TextDecoder("utf-8", { fatal: true });
try { strict.decode(new Uint8Array([0x61, 0xff])); } catch (e) { console.log("fatal", (e as Error).name); }
console.log("after", strict.decode(new Uint8Array([0x62, 0xc3, 0xa9])));
// a pending sequence from a streaming call is completed by the next whole call
const pending = new TextDecoder();
console.log("pending", sum(pending.decode(new Uint8Array([0x61, 0xe6, 0xbc]), { stream: true}) + pending.decode(new Uint8Array([0xa2, 0x62]))));
console.log("pending-bad", sum(pending.decode(new Uint8Array([0xe6]), { stream: true}) + pending.decode(new Uint8Array([0x62]))));

// long inputs: ASCII, CJK, mixed, mixed with malformed bytes, lone surrogates
let ascii = "";
for (let i = 0; i < 70000; i++) ascii += String.fromCharCode(0x20 + (i * 7) % 95);
let cjk = "";
for (let i = 0; i < 40000; i++) cjk += String.fromCharCode(0x4e00 + (i * 13) % 20000);
let mixed = "";
for (let i = 0; i < 30000; i++) mixed += i % 5 === 0 ? "😀" : i % 3 === 0 ? "é" : i % 7 === 0 ? "\ud800" : "k";
for (const s of [ascii, cjk, mixed, ascii + cjk + mixed]) {
  const e = encoder.encode(s);
  const d = decoder.decode(e);
  const into = new Uint8Array(e.length - 1);
  const r = encoder.encodeInto(s, into);
  console.log("long", sum(s), bytesSum(e, e.length), sum(d), r.read, r.written, bytesSum(into, r.written));
}
const noisy = encoder.encode(mixed + cjk);
for (let i = 5; i < noisy.length; i += 997) noisy[i] = i % 2 === 0 ? 0xff : 0x80;
console.log("noisy", sum(decoder.decode(noisy)));
try { new TextDecoder("utf-8", { fatal: true }).decode(noisy); } catch (e) { console.log("noisy fatal", (e as Error).name); }
