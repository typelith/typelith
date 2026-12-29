// Vendored from web-platform-tests/wpt@3d7a5a5ccb0373abe7072dab20be08072ac99753 (encoding/).
// Covers legacy multi-byte error and valid/streaming vectors from:
//   encoding/legacy-mb-japanese/{euc-jp,shift_jis,iso-2022-jp}/*-decode-errors.html
//   encoding/legacy-mb-korean/euc-kr/euckr-decode-errors.html
//   encoding/legacy-mb-tchinese/big5/big5-decode-errors.html
//   encoding/textdecoder-eof.any.js
//   encoding/textdecoder-mistakes.any.js

export interface LegacyVector {
  readonly encoding: string;
  readonly bytes: readonly number[];
  readonly expected: string;
  readonly name: string;
  /** True if Node 26.12.1 ICU diverges from WHATWG WPT on this vector. */
  readonly nodeIcuQuirk?: boolean;
}

// Error vectors from WPT legacy-mb-*/*-decode-errors.html
export const LEGACY_MB_ERROR_VECTORS: readonly LegacyVector[] = [
  // eucjp-decode-errors.html (all 11)
  { encoding: "euc-jp", bytes: [0xb0], expected: "\uFFFD", name: "euc-jp: lead B0 at EOF" },
  { encoding: "euc-jp", bytes: [0xb0, 0xb5, 0xb0], expected: "\u5727\uFFFD", name: "euc-jp: B0 B5 B0" },
  { encoding: "euc-jp", bytes: [0xb0, 0xb0, 0xb0], expected: "\u65ed\uFFFD", name: "euc-jp: B0 B0 B0" },
  { encoding: "euc-jp", bytes: [0xff], expected: "\uFFFD", name: "euc-jp: lead FF" },
  { encoding: "euc-jp", bytes: [0xb0, 0xb5, 0xff], expected: "\u5727\uFFFD", name: "euc-jp: B0 B5 FF" },
  { encoding: "euc-jp", bytes: [0x91], expected: "\uFFFD", name: "euc-jp: lead 91", nodeIcuQuirk: true },
  { encoding: "euc-jp", bytes: [0xb0, 0xb5, 0x91], expected: "\u5727\uFFFD", name: "euc-jp: B0 B5 91", nodeIcuQuirk: true },
  { encoding: "euc-jp", bytes: [0xb0, 0x31], expected: "\uFFFD1", name: "euc-jp: trail 31 pushed back" },
  { encoding: "euc-jp", bytes: [0xb0, 0xff], expected: "\uFFFD", name: "euc-jp: trail FF" },
  { encoding: "euc-jp", bytes: [0xb0, 0xa0], expected: "\uFFFD", name: "euc-jp: trail A0" },
  { encoding: "euc-jp", bytes: [0xa2, 0xb9], expected: "\uFFFD", name: "euc-jp: null pointer A2 B9" },

  // sjis-decode-errors.html (all 10)
  { encoding: "shift_jis", bytes: [0xfa], expected: "\uFFFD", name: "shift_jis: lead FA at EOF" },
  { encoding: "shift_jis", bytes: [0xfa, 0x6e, 0xfa], expected: "\u4f56\uFFFD", name: "shift_jis: FA 6E FA" },
  { encoding: "shift_jis", bytes: [0xfa, 0xfa, 0xfa], expected: "\u6d04\uFFFD", name: "shift_jis: FA FA FA" },
  { encoding: "shift_jis", bytes: [0xff], expected: "\uFFFD", name: "shift_jis: lead FF" },
  { encoding: "shift_jis", bytes: [0xa0], expected: "\uFFFD", name: "shift_jis: lead A0" },
  { encoding: "shift_jis", bytes: [0xe1], expected: "\uFFFD", name: "shift_jis: lead E1 at EOF" },
  { encoding: "shift_jis", bytes: [0xfa, 0xfa, 0xff], expected: "\u6d04\uFFFD", name: "shift_jis: FA FA FF" },
  { encoding: "shift_jis", bytes: [0xfa, 0xfd], expected: "\uFFFD", name: "shift_jis: trail FD", nodeIcuQuirk: true },
  { encoding: "shift_jis", bytes: [0xfa, 0xfe], expected: "\uFFFD", name: "shift_jis: trail FE", nodeIcuQuirk: true },
  { encoding: "shift_jis", bytes: [0x81, 0xb5], expected: "\uFFFD", name: "shift_jis: null pointer 81 B5" },

  // euckr-decode-errors.html (all 8)
  { encoding: "euc-kr", bytes: [0xb0], expected: "\uFFFD", name: "euc-kr: lead B0 at EOF" },
  { encoding: "euc-kr", bytes: [0xb0, 0xb5, 0xb0], expected: "\uac20\uFFFD", name: "euc-kr: B0 B5 B0" },
  { encoding: "euc-kr", bytes: [0xb0, 0xb0, 0xb0], expected: "\uac19\uFFFD", name: "euc-kr: B0 B0 B0" },
  { encoding: "euc-kr", bytes: [0xff], expected: "\uFFFD", name: "euc-kr: lead FF" },
  { encoding: "euc-kr", bytes: [0xb0, 0xb0, 0xff], expected: "\uac19\uFFFD", name: "euc-kr: B0 B0 FF" },
  { encoding: "euc-kr", bytes: [0xb0, 0x31], expected: "\uFFFD1", name: "euc-kr: trail 31 pushed back" },
  { encoding: "euc-kr", bytes: [0xb0, 0xff], expected: "\uFFFD", name: "euc-kr: trail FF" },
  { encoding: "euc-kr", bytes: [0x81, 0x5b], expected: "\uFFFD[", name: "euc-kr: null pointer 81 5B pushes back [", nodeIcuQuirk: true },

  // big5-decode-errors.html (all 8)
  { encoding: "big5", bytes: [0xab], expected: "\uFFFD", name: "big5: lead AB at EOF" },
  { encoding: "big5", bytes: [0xab, 0xb5, 0xab], expected: "\u594f\uFFFD", name: "big5: AB B5 AB" },
  { encoding: "big5", bytes: [0xab, 0xab, 0xab], expected: "\u5782\uFFFD", name: "big5: AB AB AB" },
  { encoding: "big5", bytes: [0xff], expected: "\uFFFD", name: "big5: lead FF", nodeIcuQuirk: true },
  { encoding: "big5", bytes: [0xab, 0xab, 0xff], expected: "\u5782\uFFFD", name: "big5: AB AB FF", nodeIcuQuirk: true },
  { encoding: "big5", bytes: [0xab, 0x31], expected: "\uFFFD1", name: "big5: trail 31 pushed back" },
  { encoding: "big5", bytes: [0xab, 0xff], expected: "\uFFFD", name: "big5: trail FF", nodeIcuQuirk: true },
  { encoding: "big5", bytes: [0xc8, 0xf2], expected: "\uFFFD", name: "big5: null pointer C8 F2", nodeIcuQuirk: true },

  // iso2022jp-decode-errors.html (all 8)
  { encoding: "iso-2022-jp", bytes: [0x0e, 0x24, 0x42, 0x79, 0x56, 0x1b, 0x28, 0x42], expected: "\uFFFD$ByV", name: "iso-2022-jp: ascii 0E" },
  { encoding: "iso-2022-jp", bytes: [0x1b, 0x28, 0x4a, 0x0f, 0x1b, 0x28, 0x42], expected: "\uFFFD", name: "iso-2022-jp: roman 0F" },
  { encoding: "iso-2022-jp", bytes: [0x1b, 0x28, 0x49, 0x65, 0x1b, 0x28, 0x42], expected: "\uFFFD", name: "iso-2022-jp: katakana 65" },
  { encoding: "iso-2022-jp", bytes: [0x1b, 0x24, 0x42, 0x7f, 0x56, 0x1b, 0x28, 0x42], expected: "\uFFFD\uFFFD", name: "iso-2022-jp: lead 7F" },
  { encoding: "iso-2022-jp", bytes: [0x1b, 0x24, 0x42, 0x24, 0x74], expected: "\uFFFD", name: "iso-2022-jp: null pointer 24 74" },
  { encoding: "iso-2022-jp", bytes: [0x1b, 0x24, 0x42, 0x79, 0x7f, 0x1b, 0x28, 0x42], expected: "\uFFFD", name: "iso-2022-jp: trail 7F" },
  { encoding: "iso-2022-jp", bytes: [0x1b, 0x65, 0x79, 0x56, 0x1b, 0x28, 0x42], expected: "\uFFFDeyV", name: "iso-2022-jp: escape start 1B 65" },
  { encoding: "iso-2022-jp", bytes: [0x1b, 0x24, 0x65, 0x79, 0x56, 0x1b, 0x28, 0x42], expected: "\uFFFD$eyV", name: "iso-2022-jp: escape 1B 24 65" },

  // Big5 EOF & push-back vectors from textdecoder-eof.any.js (Node ICU maps 0x81 0x40 to PUA U+EEB8)
  { encoding: "big5", bytes: [0x81, 0x40], expected: "\uFFFD@", name: "big5: 81 40 pushes back @", nodeIcuQuirk: true },
  { encoding: "big5", bytes: [0x81, 0x81], expected: "\uFFFD", name: "big5: 81 81", nodeIcuQuirk: true },
  { encoding: "big5", bytes: [0x87, 0x87, 0x40], expected: "\uFFFD@", name: "big5: 87 87 40", nodeIcuQuirk: true },
];

// Valid multi-byte streaming & mislabel vectors (all split points including empty chunk between split bytes)
// From encoding/textdecoder-mistakes.any.js
export const LEGACY_MB_VALID_STREAM_VECTORS: readonly LegacyVector[] = [
  // GBK / GB18030 (2-byte and 4-byte)
  { encoding: "gbk", bytes: [0xc4, 0xe3, 0xba, 0xc3], expected: "\u4f60\u597d", name: "gbk:你好" },
  { encoding: "gb18030", bytes: [0xc4, 0xe3, 0xba, 0xc3, 0x94, 0x39, 0xfc, 0x36], expected: "\u4f60\u597d\u{1f600}", name: "gb18030:你好😀" },
  { encoding: "gb18030", bytes: [0x81, 0x30, 0x81, 0x30, 0x90, 0x30, 0x81, 0x30], expected: "\u0080\u{10000}", name: "gb18030:4-byte BMP+SMP" },
  // Big5 (including HKSCS 2-codepoint mappings U+00CA+U+0304 and U+00CA+U+030C; Node ICU maps to PUA U+F325/U+F327)
  { encoding: "big5", bytes: [0xa7, 0x41, 0xa6, 0x6e], expected: "\u4f60\u597d", name: "big5:你好" },
  { encoding: "big5", bytes: [0x88, 0x62, 0x88, 0x64], expected: "\u00ca\u0304\u00ca\u030c", name: "big5:HKSCS combining pairs", nodeIcuQuirk: true },
  // Shift_JIS (including half-width katakana, kanji, and WPT mislabels 0x5c / 0x7e / 0x81 0x7c)
  { encoding: "shift_jis", bytes: [0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd], expected: "\u3053\u3093\u306b\u3061\u306f", name: "shift_jis:こんにちは" },
  { encoding: "shift_jis", bytes: [0x5c, 0x7e, 0x81, 0x7c, 0xb1], expected: "\\~\uFF0D\uFF71", name: "shift_jis:mislabels+katakana" },
  // EUC-JP (2-byte JIS0208, 2-byte katakana 0x8E, 3-byte JIS0212 0x8F, and WPT mislabels)
  { encoding: "euc-jp", bytes: [0xa4, 0xb3, 0xa4, 0xf3, 0x8e, 0xb1, 0x8f, 0xb0, 0xa1], expected: "\u3053\u3093\uFF71\u4e02", name: "euc-jp:JIS0208+katakana+JIS0212" },
  { encoding: "euc-jp", bytes: [0x5c, 0x7e, 0xa1, 0xdd], expected: "\\~\uFF0D", name: "euc-jp:mislabels" },
  // EUC-KR
  { encoding: "euc-kr", bytes: [0xbe, 0xc8, 0xb3, 0xe7, 0xc7, 0xcf, 0xbc, 0xbc, 0xbf, 0xe4], expected: "\uc548\ub155\ud558\uc138\uc694", name: "euc-kr:안녕하세요" },
  // ISO-2022-JP (ASCII -> JIS0208 -> Roman -> Katakana -> ASCII)
  { encoding: "iso-2022-jp", bytes: [0x41, 0x1b, 0x24, 0x42, 0x24, 0x33, 0x24, 0x73, 0x1b, 0x28, 0x4a, 0x5c, 0x7e, 0x1b, 0x28, 0x49, 0x31, 0x1b, 0x28, 0x42, 0x5a], expected: "A\u3053\u3093\xA5\u203E\uFF71Z", name: "iso-2022-jp:state transitions" },
];
