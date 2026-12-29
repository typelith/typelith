// Vendored from web-platform-tests/wpt@3d7a5a5ccb0373abe7072dab20be08072ac99753 (encoding/streams/).
// Covers decode-attributes, decode-bad-chunks, decode-ignore-bom, decode-incomplete-input,
// decode-non-utf8, decode-split-character, decode-utf8, encode-utf8, encode-bad-chunks.

export interface StreamNonUtf8Case {
  readonly name: string;
  readonly value: readonly number[];
  readonly expected: string;
  readonly invalid?: readonly number[];
}

// From encoding/streams/decode-non-utf8.any.js + extra STD-2 legacy encodings
export const STREAM_NON_UTF8_CASES: readonly StreamNonUtf8Case[] = [
  { name: "UTF-16BE", value: [108, 52], expected: "\u6c34", invalid: [0xd8, 0x00] },
  { name: "UTF-16LE", value: [52, 108], expected: "\u6c34", invalid: [0x00, 0xd8] },
  { name: "Shift_JIS", value: [144, 133], expected: "\u6c34", invalid: [255] },
  { name: "ISO-2022-JP", value: [65, 66, 67, 0x1b, 65, 66, 67], expected: "ABC\uFFFDABC", invalid: [0x0e] },
  { name: "ISO-8859-14", value: [100, 240, 114], expected: "d\u0175r" },
  // Additional STD-2 legacy multi-byte encodings through TextDecoderStream
  { name: "gb18030", value: [0xc4, 0xe3, 0x94, 0x39, 0xfc, 0x36], expected: "\u4f60\u{1f600}", invalid: [0x81, 0x30, 0xfe] },
  { name: "gbk", value: [0xc4, 0xe3, 0xba, 0xc3], expected: "\u4f60\u597d", invalid: [0xc4] },
  { name: "big5", value: [0xa7, 0x41, 0xa6, 0x6e], expected: "\u4f60\u597d", invalid: [0xa7] },
  { name: "euc-jp", value: [0xa4, 0xb3, 0xa4, 0xf3], expected: "\u3053\u3093", invalid: [0x8e] },
  { name: "euc-kr", value: [0xbe, 0xc8, 0xb3, 0xe7], expected: "\uc548\ub155", invalid: [0xb0] },
];

// From encoding/streams/decode-utf8.any.js & encoding/streams/decode-split-character.any.js
export const STREAM_UTF8_INPUT: readonly number[] = [73, 32, 240, 159, 146, 153, 32, 115, 116, 114, 101, 97, 109, 115];
export const STREAM_UTF8_EXPECTED = "I \u{1F499} streams";

// From encoding/streams/encode-utf8.any.js
export interface StreamEncodeCase {
  readonly input: readonly string[];
  readonly output: readonly (readonly number[])[];
  readonly description: string;
}

const astral = "\u{1F499}";
const astralEnc: readonly number[] = [0xf0, 0x9f, 0x92, 0x99];
const lead = astral[0]!;
const trail = astral[1]!;
const repl: readonly number[] = [0xef, 0xbf, 0xbd];
const longAscii = "a".repeat(100);
const longAsciiEnc: number[] = [];
for (let i = 0; i < 100; i++) longAsciiEnc.push(0x61);
const longLatin = "\xff".repeat(100);
const longLatinEnc: number[] = [];
for (let i = 0; i < 100; i++) { longLatinEnc.push(195); longLatinEnc.push(191); }

export const STREAM_ENCODE_UTF8_CASES: readonly StreamEncodeCase[] = [
  { input: [STREAM_UTF8_EXPECTED], output: [STREAM_UTF8_INPUT], description: "one string -> one chunk" },
  { input: [lead, trail], output: [astralEnc], description: "split surrogate pair" },
  { input: [lead, trail + astral], output: [[...astralEnc, ...astralEnc]], description: "split pair followed by astral" },
  { input: [lead, trail + lead, trail], output: [astralEnc, astralEnc], description: "two consecutive split pairs" },
  { input: [lead, astral], output: [[...repl, ...astralEnc]], description: "unmatched lead then astral" },
  { input: [lead, "A"], output: [[...repl, 65]], description: "unmatched lead then ASCII" },
  { input: [lead, lead, trail], output: [repl, astralEnc], description: "unmatched lead then split pair" },
  { input: [lead, lead], output: [repl, repl], description: "two unmatched leads" },
  { input: [lead + lead, trail], output: [repl, astralEnc], description: "double lead then trail" },
  { input: [trail, astral], output: [repl, astralEnc], description: "unmatched trail then astral" },
  { input: [lead, "", trail], output: [astralEnc], description: "lead carried past empty chunk" },
  { input: [lead, ""], output: [repl], description: "lead flushed after empty chunk" },
  { input: [""], output: [], description: "single empty chunk -> no output" },
  { input: ["", STREAM_UTF8_EXPECTED], output: [STREAM_UTF8_INPUT], description: "leading empty chunk ignored" },
  { input: [STREAM_UTF8_EXPECTED, ""], output: [STREAM_UTF8_INPUT], description: "trailing empty chunk ignored" },
  { input: ["A"], output: [[65]], description: "plain ASCII" },
  { input: ["\xff"], output: [[195, 191]], description: "ISO-8859-1 range" },
  { input: [longAscii + trail + longAscii + astral], output: [[...longAsciiEnc, ...repl, ...longAsciiEnc, ...astralEnc]], description: "unmatched trail in long chunk" },
  { input: [longAscii + lead, trail + longAscii + lead, trail], output: [longAsciiEnc, [...astralEnc, ...longAsciiEnc], astralEnc], description: "split between long chunks" },
  { input: [lead, longLatin], output: [[...repl, ...longLatinEnc]], description: "lead then long Latin-1" },
  { input: ["\uFEFF\u2603"], output: [[0xef, 0xbb, 0xbf, 0xe2, 0x98, 0x83]], description: "BOM preserved" },
  { input: ["\uFFFE\u2603"], output: [[0xef, 0xbf, 0xbe, 0xe2, 0x98, 0x83]], description: "reversed BOM preserved" },
  { input: ["\uEFBB\uBF4E\u4F54"], output: [[0xee, 0xbe, 0xbb, 0xeb, 0xbd, 0x8e, 0xe4, 0xbd, 0x94]], description: "UTF-16 resembling UTF-8 BOM not sniffed" },
  { input: ["\uBBEF\u4EBF\u544F"], output: [[0xeb, 0xaf, 0xaf, 0xe4, 0xba, 0xbf, 0xe5, 0x91, 0x8f]], description: "reversed UTF-16 resembling UTF-8 BOM not sniffed" },
];
