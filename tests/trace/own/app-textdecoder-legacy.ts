// G-STD-006: a feed served as GBK / Shift_JIS / Big5 / windows-1252 needs the WHATWG legacy decoders.
// Regression: constructing a TextDecoder with a supported legacy label used to throw RangeError.
const cases: [string, number[]][] = [
  ["gbk", [0xc4, 0xe3, 0xba, 0xc3]],
  ["gb18030", [0xc4, 0xe3, 0xba, 0xc3]],
  ["big5", [0xa7, 0x41, 0xa6, 0x6e]],
  ["shift_jis", [0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]],
  ["windows-1252", [0x80, 0x93, 0x68, 0x69, 0x94]],
  ["iso-8859-1", [0xe9, 0x74, 0xe9]],
  ["utf-16le", [0x60, 0x4f, 0x7d, 0x59]],
];
for (const [label, bytes] of cases) {
  try {
    const d = new TextDecoder(label);
    console.log(label + " -> " + d.encoding + " " + d.decode(new Uint8Array(bytes)));
  } catch (e) {
    console.log(label + " threw " + (e instanceof Error ? e.name : "?"));
  }
}
