// TextDecoder legacy encodings, fatal mode: a malformed sequence throws TypeError; the same bytes decode with U+FFFD otherwise;
// a thrown decode leaves the decoder reusable.
function show(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) out += (i ? " " : "") + s.charCodeAt(i).toString(16);
  return out;
}
const cases: [string, number[]][] = [
  ["gbk", [0x81, 0x20]],
  ["gbk", [0xc4]],
  ["gb18030", [0x84, 0x31, 0xa4, 0x39]],
  ["big5", [0xa7]],
  ["shift_jis", [0x82, 0x20]],
  ["euc-jp", [0x8e]],
  ["euc-kr", [0xc1, 0x20]],
  ["windows-1252", [0x41, 0x81, 0x42]],
  ["windows-1253", [0xaa]],
  ["utf-16le", [0x00, 0xd8]],
  ["utf-16le", [0x41]],
  ["utf-16be", [0xdc, 0x00, 0x00, 0x41]],
  ["iso-8859-7", [0xa4, 0xa5]],
];
for (const [label, bytes] of cases) {
  const data = new Uint8Array(bytes);
  let loose = "";
  try { loose = show(new TextDecoder(label).decode(data)); } catch (e) { loose = "threw"; }
  let strict = "";
  try {
    strict = "ok " + show(new TextDecoder(label, { fatal: true }).decode(data));
  } catch (e) {
    strict = (e instanceof TypeError ? "TypeError " : "?") + (e as Error).message;
  }
  console.log(label + " [" + loose + "] fatal: " + strict);
}
const d = new TextDecoder("gbk", { fatal: true });
console.log(d.fatal, d.ignoreBOM, d.encoding);
try { d.decode(new Uint8Array([0x81, 0x20])); } catch (e) { console.log("first", (e as Error).name); }
console.log("again", d.decode(new Uint8Array([0xc4, 0xe3])));
// a pending lead byte at the end of a streamed chunk is not an error until the stream ends
const s = new TextDecoder("gbk", { fatal: true });
console.log(JSON.stringify(s.decode(new Uint8Array([0xc4]), { stream: true })));
console.log(s.decode(new Uint8Array([0xe3])));
const t = new TextDecoder("shift_jis", { fatal: true });
t.decode(new Uint8Array([0x82]), { stream: true });
try { t.decode(); } catch (e) { console.log("flush", (e as Error).name, (e as Error).message); }
