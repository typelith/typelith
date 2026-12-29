// Vendored from web-platform-tests/wpt@3d7a5a5ccb0373abe7072dab20be08072ac99753 (encoding/).
// Covers api-basics, api-surrogates-utf8, textencoder-utf16-surrogates, encodeInto,
// textdecoder-byte-order-marks, textdecoder-ignorebom, textdecoder-fatal,
// textdecoder-fatal-streaming, textdecoder-utf16-surrogates, textdecoder-streaming,
// textdecoder-eof, and textdecoder-mistakes (UTF-8 / UTF-16LE / UTF-16BE).

export interface BasicSample {
  readonly encoding: string;
  readonly bytes: readonly number[];
}

// From encoding/api-basics.any.js
export const API_BASICS_STRING = "z\xA2\u6C34\uD834\uDD1E\uF8FF\uDBFF\uDFFD\uFFFE";
export const API_BASICS_SAMPLES: readonly BasicSample[] = [
  {
    encoding: "utf-8",
    bytes: [0x7a, 0xc2, 0xa2, 0xe6, 0xb0, 0xb4, 0xf0, 0x9d, 0x84, 0x9e, 0xef, 0xa3, 0xbf, 0xf4, 0x8f, 0xbf, 0xbd, 0xef, 0xbf, 0xbe],
  },
  {
    encoding: "utf-16le",
    bytes: [0x7a, 0x00, 0xa2, 0x00, 0x34, 0x6c, 0x34, 0xd8, 0x1e, 0xdd, 0xff, 0xf8, 0xff, 0xdb, 0xfd, 0xdf, 0xfe, 0xff],
  },
  {
    encoding: "utf-16be",
    bytes: [0x00, 0x7a, 0x00, 0xa2, 0x6c, 0x34, 0xd8, 0x34, 0xdd, 0x1e, 0xf8, 0xff, 0xdb, 0xff, 0xdf, 0xfd, 0xff, 0xfe],
  },
  {
    encoding: "utf-16",
    bytes: [0x7a, 0x00, 0xa2, 0x00, 0x34, 0x6c, 0x34, 0xd8, 0x1e, 0xdd, 0xff, 0xf8, 0xff, 0xdb, 0xfd, 0xdf, 0xfe, 0xff],
  },
];

// From encoding/api-surrogates-utf8.any.js & encoding/textencoder-utf16-surrogates.any.js
export interface SurrogateEncodeCase {
  readonly input: string;
  readonly expected: readonly number[];
  readonly decoded: string;
  readonly name: string;
}
export const SURROGATE_ENCODE_CASES: readonly SurrogateEncodeCase[] = [
  { input: "abc123", expected: [0x61, 0x62, 0x63, 0x31, 0x32, 0x33], decoded: "abc123", name: "Sanity check" },
  { input: "\uD800", expected: [0xef, 0xbf, 0xbd], decoded: "\uFFFD", name: "lone surrogate lead" },
  { input: "\uDC00", expected: [0xef, 0xbf, 0xbd], decoded: "\uFFFD", name: "lone surrogate trail" },
  { input: "abc\uD800123", expected: [0x61, 0x62, 0x63, 0xef, 0xbf, 0xbd, 0x31, 0x32, 0x33], decoded: "abc\uFFFD123", name: "surrogate lead in string" },
  { input: "abc\uDC00123", expected: [0x61, 0x62, 0x63, 0xef, 0xbf, 0xbd, 0x31, 0x32, 0x33], decoded: "abc\uFFFD123", name: "surrogate trail in string" },
  { input: "\uD800\u0000", expected: [0xef, 0xbf, 0xbd, 0x00], decoded: "\uFFFD\u0000", name: "unmatched surrogate lead" },
  { input: "\uDC00\u0000", expected: [0xef, 0xbf, 0xbd, 0x00], decoded: "\uFFFD\u0000", name: "unmatched surrogate trail" },
  { input: "\uDC00\uD800", expected: [0xef, 0xbf, 0xbd, 0xef, 0xbf, 0xbd], decoded: "\uFFFD\uFFFD", name: "swapped surrogate pair" },
  { input: "\uD834\uDD1E", expected: [0xf0, 0x9d, 0x84, 0x9e], decoded: "\uD834\uDD1E", name: "MUSICAL SYMBOL G CLEF (U+1D11E)" },
];

// From encoding/encodeInto.any.js
export interface EncodeIntoCase {
  readonly input: string;
  readonly read: number;
  readonly destinationLength: number;
  readonly written: readonly number[];
}
export const ENCODE_INTO_CASES: readonly EncodeIntoCase[] = [
  { input: "Hi", read: 0, destinationLength: 0, written: [] },
  { input: "A", read: 1, destinationLength: 10, written: [0x41] },
  { input: "\u{1D306}", read: 2, destinationLength: 4, written: [0xf0, 0x9d, 0x8c, 0x86] },
  { input: "\u{1D306}A", read: 0, destinationLength: 3, written: [] },
  { input: "\uD834A\uDF06A\xA5Hi", read: 5, destinationLength: 10, written: [0xef, 0xbf, 0xbd, 0x41, 0xef, 0xbf, 0xbd, 0x41, 0xc2, 0xa5] },
  { input: "A\uDF06", read: 2, destinationLength: 4, written: [0x41, 0xef, 0xbf, 0xbd] },
  { input: "\xA5\xA5", read: 2, destinationLength: 4, written: [0xc2, 0xa5, 0xc2, 0xa5] },
];

// From encoding/textdecoder-byte-order-marks.any.js & encoding/textdecoder-ignorebom.any.js
export interface BomCase {
  readonly encoding: string;
  readonly bom: readonly number[];
  readonly bytes: readonly number[];
  readonly abcBytes: readonly number[];
}
export const BOM_STRING = "z\xA2\u6C34\uD834\uDD1E\uDBFF\uDFFD";
export const BOM_CASES: readonly BomCase[] = [
  {
    encoding: "utf-8",
    bom: [0xef, 0xbb, 0xbf],
    bytes: [0x7a, 0xc2, 0xa2, 0xe6, 0xb0, 0xb4, 0xf0, 0x9d, 0x84, 0x9e, 0xf4, 0x8f, 0xbf, 0xbd],
    abcBytes: [0xef, 0xbb, 0xbf, 0x61, 0x62, 0x63],
  },
  {
    encoding: "utf-16le",
    bom: [0xff, 0xfe],
    bytes: [0x7a, 0x00, 0xa2, 0x00, 0x34, 0x6c, 0x34, 0xd8, 0x1e, 0xdd, 0xff, 0xdb, 0xfd, 0xdf],
    abcBytes: [0xff, 0xfe, 0x61, 0x00, 0x62, 0x00, 0x63, 0x00],
  },
  {
    encoding: "utf-16be",
    bom: [0xfe, 0xff],
    bytes: [0x00, 0x7a, 0x00, 0xa2, 0x6c, 0x34, 0xd8, 0x34, 0xdd, 0x1e, 0xdb, 0xff, 0xdf, 0xfd],
    abcBytes: [0xfe, 0xff, 0x00, 0x61, 0x00, 0x62, 0x00, 0x63],
  },
];

// From encoding/textdecoder-fatal.any.js (all 34 bad sequences)
export interface FatalCase {
  readonly encoding: string;
  readonly input: readonly number[];
  readonly name: string;
}
export const FATAL_CASES: readonly FatalCase[] = [
  { encoding: "utf-8", input: [0xff], name: "invalid code" },
  { encoding: "utf-8", input: [0xc0], name: "ends early" },
  { encoding: "utf-8", input: [0xe0], name: "ends early 2" },
  { encoding: "utf-8", input: [0xc0, 0x00], name: "invalid trail" },
  { encoding: "utf-8", input: [0xc0, 0xc0], name: "invalid trail 2" },
  { encoding: "utf-8", input: [0xe0, 0x00], name: "invalid trail 3" },
  { encoding: "utf-8", input: [0xe0, 0xc0], name: "invalid trail 4" },
  { encoding: "utf-8", input: [0xe0, 0x80, 0x00], name: "invalid trail 5" },
  { encoding: "utf-8", input: [0xe0, 0x80, 0xc0], name: "invalid trail 6" },
  { encoding: "utf-8", input: [0xfc, 0x80, 0x80, 0x80, 0x80, 0x80], name: "> 0x10FFFF" },
  { encoding: "utf-8", input: [0xfe, 0x80, 0x80, 0x80, 0x80, 0x80], name: "obsolete lead byte" },
  { encoding: "utf-8", input: [0xc0, 0x80], name: "overlong U+0000 - 2 bytes" },
  { encoding: "utf-8", input: [0xe0, 0x80, 0x80], name: "overlong U+0000 - 3 bytes" },
  { encoding: "utf-8", input: [0xf0, 0x80, 0x80, 0x80], name: "overlong U+0000 - 4 bytes" },
  { encoding: "utf-8", input: [0xf8, 0x80, 0x80, 0x80, 0x80], name: "overlong U+0000 - 5 bytes" },
  { encoding: "utf-8", input: [0xfc, 0x80, 0x80, 0x80, 0x80, 0x80], name: "overlong U+0000 - 6 bytes" },
  { encoding: "utf-8", input: [0xc1, 0xbf], name: "overlong U+007F - 2 bytes" },
  { encoding: "utf-8", input: [0xe0, 0x81, 0xbf], name: "overlong U+007F - 3 bytes" },
  { encoding: "utf-8", input: [0xf0, 0x80, 0x81, 0xbf], name: "overlong U+007F - 4 bytes" },
  { encoding: "utf-8", input: [0xf8, 0x80, 0x80, 0x81, 0xbf], name: "overlong U+007F - 5 bytes" },
  { encoding: "utf-8", input: [0xfc, 0x80, 0x80, 0x80, 0x81, 0xbf], name: "overlong U+007F - 6 bytes" },
  { encoding: "utf-8", input: [0xe0, 0x9f, 0xbf], name: "overlong U+07FF - 3 bytes" },
  { encoding: "utf-8", input: [0xf0, 0x80, 0x9f, 0xbf], name: "overlong U+07FF - 4 bytes" },
  { encoding: "utf-8", input: [0xf8, 0x80, 0x80, 0x9f, 0xbf], name: "overlong U+07FF - 5 bytes" },
  { encoding: "utf-8", input: [0xfc, 0x80, 0x80, 0x80, 0x9f, 0xbf], name: "overlong U+07FF - 6 bytes" },
  { encoding: "utf-8", input: [0xf0, 0x8f, 0xbf, 0xbf], name: "overlong U+FFFF - 4 bytes" },
  { encoding: "utf-8", input: [0xf8, 0x80, 0x8f, 0xbf, 0xbf], name: "overlong U+FFFF - 5 bytes" },
  { encoding: "utf-8", input: [0xfc, 0x80, 0x80, 0x8f, 0xbf, 0xbf], name: "overlong U+FFFF - 6 bytes" },
  { encoding: "utf-8", input: [0xf8, 0x84, 0x8f, 0xbf, 0xbf], name: "overlong U+10FFFF - 5 bytes" },
  { encoding: "utf-8", input: [0xfc, 0x80, 0x84, 0x8f, 0xbf, 0xbf], name: "overlong U+10FFFF - 6 bytes" },
  { encoding: "utf-8", input: [0xed, 0xa0, 0x80], name: "lead surrogate" },
  { encoding: "utf-8", input: [0xed, 0xb0, 0x80], name: "trail surrogate" },
  { encoding: "utf-8", input: [0xed, 0xa0, 0x80, 0xed, 0xb0, 0x80], name: "surrogate pair" },
  { encoding: "utf-16le", input: [0x00], name: "truncated code unit" },
  { encoding: "utf-16be", input: [0x00], name: "truncated code unit (be)" },
];

// From encoding/textdecoder-utf16-surrogates.any.js
export interface Utf16SurrogateCase {
  readonly encoding: string;
  readonly input: readonly number[];
  readonly expected: string;
  readonly name: string;
}
export const UTF16_SURROGATE_CASES: readonly Utf16SurrogateCase[] = [
  { encoding: "utf-16le", input: [0x00, 0xd8], expected: "\uFFFD", name: "lone surrogate lead" },
  { encoding: "utf-16le", input: [0x00, 0xdc], expected: "\uFFFD", name: "lone surrogate trail" },
  { encoding: "utf-16le", input: [0x00, 0xd8, 0x00, 0x00], expected: "\uFFFD\u0000", name: "unmatched surrogate lead" },
  { encoding: "utf-16le", input: [0x00, 0xdc, 0x00, 0x00], expected: "\uFFFD\u0000", name: "unmatched surrogate trail" },
  { encoding: "utf-16le", input: [0x00, 0xdc, 0x00, 0xd8], expected: "\uFFFD\uFFFD", name: "swapped surrogate pair" },
  { encoding: "utf-16be", input: [0xd8, 0x00], expected: "\uFFFD", name: "lone surrogate lead (be)" },
  { encoding: "utf-16be", input: [0xdc, 0x00], expected: "\uFFFD", name: "lone surrogate trail (be)" },
  { encoding: "utf-16be", input: [0xd8, 0x00, 0x00, 0x00], expected: "\uFFFD\u0000", name: "unmatched surrogate lead (be)" },
  { encoding: "utf-16be", input: [0xdc, 0x00, 0x00, 0x00], expected: "\uFFFD\u0000", name: "unmatched surrogate trail (be)" },
  { encoding: "utf-16be", input: [0xdc, 0x00, 0xd8, 0x00], expected: "\uFFFD\uFFFD", name: "swapped surrogate pair (be)" },
];

// From encoding/textdecoder-streaming.any.js
export const STREAMING_STRING = "\x00123ABCabc\x80\xFF\u0100\u1000\uFFFD\uD800\uDC00\uDBFF\uDFFF";
export const STREAMING_OCTETS: readonly { readonly encoding: string; readonly bytes: readonly number[] }[] = [
  {
    encoding: "utf-8",
    bytes: [
      0x00, 0x31, 0x32, 0x33, 0x41, 0x42, 0x43, 0x61, 0x62, 0x63, 0xc2, 0x80,
      0xc3, 0xbf, 0xc4, 0x80, 0xe1, 0x80, 0x80, 0xef, 0xbf, 0xbd, 0xf0, 0x90,
      0x80, 0x80, 0xf4, 0x8f, 0xbf, 0xbf,
    ],
  },
  {
    encoding: "utf-16le",
    bytes: [
      0x00, 0x00, 0x31, 0x00, 0x32, 0x00, 0x33, 0x00, 0x41, 0x00, 0x42, 0x00,
      0x43, 0x00, 0x61, 0x00, 0x62, 0x00, 0x63, 0x00, 0x80, 0x00, 0xff, 0x00,
      0x00, 0x01, 0x00, 0x10, 0xfd, 0xff, 0x00, 0xd8, 0x00, 0xdc, 0xff, 0xdb,
      0xff, 0xdf,
    ],
  },
  {
    encoding: "utf-16be",
    bytes: [
      0x00, 0x00, 0x00, 0x31, 0x00, 0x32, 0x00, 0x33, 0x00, 0x41, 0x00, 0x42,
      0x00, 0x43, 0x00, 0x61, 0x00, 0x62, 0x00, 0x63, 0x00, 0x80, 0x00, 0xff,
      0x01, 0x00, 0x10, 0x00, 0xff, 0xfd, 0xd8, 0x00, 0xdc, 0x00, 0xdb, 0xff,
      0xdf, 0xff,
    ],
  },
];

// From encoding/textdecoder-eof.any.js & encoding/textdecoder-mistakes.any.js
export interface EofVector {
  readonly encoding: string;
  readonly bytes: readonly number[];
  readonly expected: string;
}
export const UTF8_EOF_VECTORS: readonly EofVector[] = [
  { encoding: "utf-8", bytes: [0xf0], expected: "\uFFFD" },
  { encoding: "utf-8", bytes: [0xf0, 0x9f], expected: "\uFFFD" },
  { encoding: "utf-8", bytes: [0xf0, 0x9f, 0x92], expected: "\uFFFD" },
  { encoding: "utf-8", bytes: [0xf0, 0x9f, 0x41], expected: "\uFFFDA" },
  { encoding: "utf-8", bytes: [0xf0, 0x41, 0x42], expected: "\uFFFDAB" },
  { encoding: "utf-8", bytes: [0xf0, 0x41, 0xf0], expected: "\uFFFDA\uFFFD" },
  { encoding: "utf-8", bytes: [0xf0, 0x8f, 0x92], expected: "\uFFFD\uFFFD\uFFFD" },
  { encoding: "utf-8", bytes: [0x00, 0xfe, 0xff], expected: "\x00\uFFFD\uFFFD" },
  { encoding: "utf-8", bytes: [0x80], expected: "\uFFFD" },
  { encoding: "utf-8", bytes: [0xf0, 0x90, 0x80], expected: "\uFFFD" },
  { encoding: "utf-8", bytes: [0xf0, 0x80, 0x80], expected: "\uFFFD\uFFFD\uFFFD" },
  { encoding: "utf-8", bytes: [0xf0, 0xc3, 0x80, 0x2a, 0x2a], expected: "\uFFFD\u00C0**" },
  { encoding: "utf-16le", bytes: [0x00, 0x00, 0x00], expected: "\x00\uFFFD" },
  { encoding: "utf-16be", bytes: [0x00, 0x00, 0x00], expected: "\x00\uFFFD" },
];
