// WPT Encoding Standard conformance runner (Node 26.12.1 referenced corpus fixture).
// Vectors vendored in tests/wpt/encoding/ from web-platform-tests/wpt@3d7a5a5ccb0373abe7072dab20be08072ac99753.
import {
  ENCODINGS_TABLE,
  VALID_LABEL_WHITESPACE,
  INVALID_LABEL_WHITESPACE,
} from "../../wpt/encoding/encodings.js";
import {
  SINGLE_BYTE_INDEXES,
  SINGLE_BYTE_FATAL,
} from "../../wpt/encoding/single-byte.js";
import {
  API_BASICS_STRING,
  API_BASICS_SAMPLES,
  SURROGATE_ENCODE_CASES,
  ENCODE_INTO_CASES,
  BOM_STRING,
  BOM_CASES,
  FATAL_CASES,
  UTF16_SURROGATE_CASES,
  STREAMING_STRING,
  STREAMING_OCTETS,
  UTF8_EOF_VECTORS,
} from "../../wpt/encoding/utf-vectors.js";
import {
  GB18030_EXPLICIT,
  GB18030_RANGES,
  GBK_POINTERS,
  ISO_2022_JP_VECTORS,
} from "../../wpt/encoding/legacy-mb-tables.js";
import {
  LEGACY_MB_ERROR_VECTORS,
  LEGACY_MB_VALID_STREAM_VECTORS,
} from "../../wpt/encoding/legacy-mb-extra.js";
import {
  STREAM_NON_UTF8_CASES,
  STREAM_UTF8_INPUT,
  STREAM_UTF8_EXPECTED,
  STREAM_ENCODE_UTF8_CASES,
} from "../../wpt/encoding/stream-vectors.js";

// The 3 iso-2022-jp WPT cases where Node 26.12.1 ICU diverges from WHATWG WPT
// (tested strictly against WHATWG WPT in packages/std/test/wpt-encoding.test.mjs).
const NODE_ICU_ISO2022JP_QUIRKS: readonly string[] = [
  "Error ESC",
  "Katakana ESC, SO / SI",
  "character, error ESC #2",
];

let totalPass = 0;
let totalFail = 0;

function hexStr(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += (i ? " " : "") + s.charCodeAt(i).toString(16);
  }
  return out;
}

class Section {
  pass = 0;
  fail = 0;
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  eq(actual: unknown, expected: unknown, label: string): void {
    if (actual === expected) {
      this.pass++;
      return;
    }
    this.fail++;
    const a = typeof actual === "string" ? hexStr(actual) : String(actual);
    const e = typeof expected === "string" ? hexStr(expected) : String(expected);
    console.log("FAIL [" + this.name + "] " + label + " got=" + a + " want=" + e);
  }
  neq(actual: unknown, expected: unknown, label: string): void {
    if (actual !== expected) {
      this.pass++;
      return;
    }
    this.fail++;
    console.log("FAIL [" + this.name + "] " + label + " unexpectedly equal");
  }
  bytesEq(actual: Uint8Array, expected: readonly number[], label: string): void {
    let ok = actual.length === expected.length;
    if (ok) {
      for (let i = 0; i < expected.length; i++) {
        if (actual[i] !== expected[i]) {
          ok = false;
          break;
        }
      }
    }
    if (ok) {
      this.pass++;
      return;
    }
    this.fail++;
    console.log("FAIL [" + this.name + "] " + label + " bytes mismatch len=" + actual.length + "/" + expected.length);
  }
  throws(kind: "TypeError" | "RangeError" | "Error", fn: () => void, label: string): void {
    try {
      fn();
      this.fail++;
      console.log("FAIL [" + this.name + "] " + label + " did not throw " + kind);
    } catch (e) {
      const ok = kind === "TypeError"
        ? e instanceof TypeError
        : kind === "RangeError"
          ? e instanceof RangeError
          : e instanceof Error;
      if (ok) {
        this.pass++;
      } else {
        this.fail++;
        console.log("FAIL [" + this.name + "] " + label + " wrong error " + (e instanceof Error ? e.name : typeof e));
      }
    }
  }
  async rejects(kind: "TypeError" | "RangeError" | "Error", p: Promise<unknown>, label: string): Promise<void> {
    try {
      await p;
      this.fail++;
      console.log("FAIL [" + this.name + "] " + label + " did not reject " + kind);
    } catch (e) {
      const ok = kind === "TypeError"
        ? e instanceof TypeError
        : kind === "RangeError"
          ? e instanceof RangeError
          : e instanceof Error;
      if (ok) {
        this.pass++;
      } else {
        this.fail++;
        console.log("FAIL [" + this.name + "] " + label + " wrong rejection " + (e instanceof Error ? e.name : typeof e));
      }
    }
  }
  report(): void {
    totalPass += this.pass;
    totalFail += this.fail;
    console.log(this.name + ": PASS=" + this.pass + " FAIL=" + this.fail);
  }
}

function u8(bytes: readonly number[]): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i]!;
  return out;
}

function makeBuf(shared: boolean, bytes: readonly number[]): Uint8Array {
  const buf = shared ? new SharedArrayBuffer(bytes.length) : new ArrayBuffer(bytes.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) view[i] = bytes[i]!;
  return view;
}

function detachBuffer(buffer: ArrayBuffer): void {
  const rs = new ReadableStream({ start(c) { c.close(); }, type: "bytes" });
  rs.getReader({ mode: "byob" }).read(new Uint8Array(buffer));
}

function streamFrom<T>(chunks: readonly T[]): ReadableStream<T> {
  return new ReadableStream<T>({
    start(c) {
      for (let i = 0; i < chunks.length; i++) c.enqueue(chunks[i]!);
      c.close();
    },
  });
}

async function streamToArray<T>(rs: ReadableStream<T>): Promise<T[]> {
  const out: T[] = [];
  const reader = rs.getReader();
  while (true) {
    const r = await reader.read();
    if (r.done) break;
    out.push(r.value);
  }
  return out;
}

// 1. Labels, replacement rejection, invalid whitespace, constructor args
function runLabels(): void {
  const s = new Section("labels");
  for (const section of ENCODINGS_TABLE) {
    for (const enc of section.encodings) {
      const canonical = enc.name.toLowerCase();
      if (enc.name === "replacement") {
        for (const label of enc.labels) {
          s.throws("RangeError", () => { new TextDecoder(label); }, "replacement:" + label);
        }
      } else {
        s.eq(new TextDecoder(enc.name).encoding, canonical, "name:" + enc.name);
        for (const label of enc.labels) {
          s.eq(new TextDecoder(label).encoding, canonical, "label:" + label);
          s.eq(new TextDecoder(label.toUpperCase()).encoding, canonical, "upper:" + label);
          for (const ws of VALID_LABEL_WHITESPACE) {
            s.eq(new TextDecoder(ws + label).encoding, canonical, "lws:" + label);
            s.eq(new TextDecoder(label + ws).encoding, canonical, "tws:" + label);
            s.eq(new TextDecoder(ws + label + ws).encoding, canonical, "bws:" + label);
          }
        }
      }
      for (const label of enc.labels) {
        for (const ws of INVALID_LABEL_WHITESPACE) {
          s.throws("RangeError", () => { new TextDecoder(ws + label); }, "bad-lws:" + label);
          s.throws("RangeError", () => { new TextDecoder(label + ws); }, "bad-tws:" + label);
          s.throws("RangeError", () => { new TextDecoder(ws + label + ws); }, "bad-bws:" + label);
        }
      }
    }
  }
  s.throws("RangeError", () => { new TextDecoder("invalid-invalidLabel"); }, "invalidLabel");
  s.throws("RangeError", () => { new TextDecoder("utf-7"); }, "utf-7");
  s.throws("RangeError", () => { new TextDecoder(""); }, "empty");
  s.throws("RangeError", () => { new TextDecoder(null); }, "null");
  s.eq(new TextDecoder(undefined).encoding, "utf-8", "undefined->utf-8");
  s.eq(new TextDecoder("UTF-8".toLowerCase()).encoding, "utf-8", "transformed-utf-8");

  // Options dictionary validation (primitive options must throw TypeError)
  for (const bad of ["str", 123, true, 1n]) {
    s.throws("TypeError", () => { new TextDecoder("utf-8", bad as unknown as TextDecoderOptions); }, "opt-ctor:" + typeof bad);
    s.throws("TypeError", () => { new TextDecoder("utf-8").decode(u8([65]), bad as unknown as TextDecodeOptions); }, "opt-decode:" + typeof bad);
  }
  // Function is an object in WebIDL dictionaries
  s.eq(new TextDecoder("utf-8", (() => {}) as unknown as TextDecoderOptions).fatal, false, "opt-fn");
  s.report();
}

// 2. TextEncoder basics, surrogates, encodeInto & tail-unmodified
function runTextEncoder(): void {
  const s = new Section("textencoder");
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  s.eq(enc.encoding, "utf-8", "default encoding");
  s.bytesEq(enc.encode(), [], "encode()");
  s.bytesEq(enc.encode(undefined), [], "encode(undefined)");

  // api-basics UTF-8 round-trip
  const utf8Sample = API_BASICS_SAMPLES[0]!;
  s.bytesEq(enc.encode(API_BASICS_STRING), utf8Sample.bytes, "api-basics encode");

  // api-surrogates-utf8 & textencoder-utf16-surrogates
  for (const c of SURROGATE_ENCODE_CASES) {
    const encoded = enc.encode(c.input);
    s.bytesEq(encoded, c.expected, "surrogate encode:" + c.name);
    s.eq(dec.decode(encoded), c.decoded, "surrogate decode:" + c.name);
  }

  // encodeInto.any.js (ArrayBuffer & SharedArrayBuffer, offset 0 & 4, fillers 0, 0x80, deterministic pattern)
  const destConfigs: readonly { readonly inc: number; readonly off: number; readonly filler: number }[] = [
    { inc: 0, off: 0, filler: 0 },
    { inc: 10, off: 4, filler: 0 },
    { inc: 0, off: 0, filler: 0x80 },
    { inc: 10, off: 4, filler: 0x80 },
    { inc: 0, off: 0, filler: 0xa5 },
    { inc: 10, off: 4, filler: 0xa5 },
  ];
  for (const tc of ENCODE_INTO_CASES) {
    for (const cfg of destConfigs) {
      for (const shared of [false, true]) {
        const bufLen = tc.destinationLength + cfg.inc;
        const buf = shared ? new SharedArrayBuffer(bufLen) : new ArrayBuffer(bufLen);
        const full = new Uint8Array(buf);
        const control: number[] = [];
        for (let i = 0; i < bufLen; i++) {
          const b = cfg.filler === 0xa5 ? ((i * 37 + 13) & 0xff) : cfg.filler;
          full[i] = b;
          control.push(b);
        }
        const view = new Uint8Array(buf, cfg.off, tc.destinationLength);
        const r = enc.encodeInto(tc.input, view);
        s.eq(r.read, tc.read, "encodeInto read:" + tc.input + ":" + shared);
        s.eq(r.written, tc.written.length, "encodeInto written:" + tc.input + ":" + shared);
        let ok = true;
        for (let i = 0; i < bufLen; i++) {
          const want = (i < cfg.off || i >= cfg.off + tc.written.length) ? control[i]! : tc.written[i - cfg.off]!;
          if (full[i] !== want) { ok = false; break; }
        }
        s.eq(ok, true, "encodeInto bytes:" + tc.input + ":" + cfg.off + ":" + shared);
      }
    }
  }

  // Invalid destinations for encodeInto
  for (const shared of [false, true]) {
    const ab = shared ? new SharedArrayBuffer(8) : new ArrayBuffer(8);
    const badTargets: unknown[] = [
      ab,
      new DataView(ab),
      new Int8Array(ab),
      new Int16Array(ab),
      new Int32Array(ab),
      new Uint16Array(ab),
      new Uint32Array(ab),
      new Uint8ClampedArray(ab),
      new Float32Array(ab),
      new Float64Array(ab),
    ];
    for (let i = 0; i < badTargets.length; i++) {
      s.throws("TypeError", () => { enc.encodeInto("", badTargets[i] as unknown as Uint8Array); }, "bad-dest:" + shared + ":" + i);
    }
  }

  // encodeInto-tail-unmodified.any.js (subset of prefix lengths around SIMD/word boundaries 0..35, 63..69)
  const FILLER = 0x71;
  const prefixes = [0, 1, 2, 3, 7, 8, 15, 16, 31, 32, 33, 63, 64, 65, 69];
  for (const nonAscii of ["\u00e4", "\u20ac"]) {
    for (const prefixLen of prefixes) {
      const source = "a".repeat(prefixLen) + nonAscii + "b".repeat(16);
      let allOk = true;
      for (let destLen = 0; destLen <= source.length * 3; destLen++) {
        const dest = new Uint8Array(destLen);
        dest.fill(FILLER);
        const { read, written } = enc.encodeInto(source, dest);
        for (let i = written; i < destLen; i++) {
          if (dest[i] !== FILLER) { allOk = false; break; }
        }
        if (dec.decode(dest.subarray(0, written)) !== source.slice(0, read)) {
          allOk = false;
          break;
        }
      }
      s.eq(allOk, true, "tail-unmodified:" + nonAscii + ":" + prefixLen);
    }
  }

  // encodeInto.any.js: detached output buffer
  {
    const ab = new ArrayBuffer(10);
    const view = new Uint8Array(ab, 2, 6);
    const r0 = enc.encodeInto("", view);
    s.eq(r0.read, 0, "detached-into-pre-r");
    s.eq(r0.written, 0, "detached-into-pre-w");
    detachBuffer(ab);
    const r1 = enc.encodeInto("", view);
    s.eq(r1.read, 0, "detached-into-empty-r");
    s.eq(r1.written, 0, "detached-into-empty-w");
    const r2 = enc.encodeInto("test", view);
    s.eq(r2.read, 0, "detached-into-test-r");
    s.eq(r2.written, 0, "detached-into-test-w");
  }
  s.report();
}

// 3. UTF-8 / UTF-16LE / UTF-16BE decoding: basics, BOM/ignoreBOM, fatal, surrogates, streaming, EOF, copy, args
function runUtfDecoders(): void {
  const s = new Section("utf");
  s.eq(new TextDecoder().encoding, "utf-8", "default encoding");
  s.eq(new TextDecoder().fatal, false, "default fatal");
  s.eq(new TextDecoder().ignoreBOM, false, "default ignoreBOM");
  s.eq(new TextDecoder("utf-8", { fatal: true }).fatal, true, "fatal=true");
  s.eq(new TextDecoder("utf-8", { ignoreBOM: true }).ignoreBOM, true, "ignoreBOM=true");

  // api-basics samples (Uint8Array and ArrayBuffer)
  for (const sample of API_BASICS_SAMPLES) {
    const bytes = u8(sample.bytes);
    s.eq(new TextDecoder(sample.encoding).decode(bytes), API_BASICS_STRING, "basics u8:" + sample.encoding);
    s.eq(new TextDecoder(sample.encoding).decode(bytes.buffer), API_BASICS_STRING, "basics ab:" + sample.encoding);
  }

  // BOM handling & ignoreBOM
  for (const tc of BOM_CASES) {
    const dDefault = new TextDecoder(tc.encoding);
    const dFalse = new TextDecoder(tc.encoding, { ignoreBOM: false });
    const dTrue = new TextDecoder(tc.encoding, { ignoreBOM: true });
    s.eq(dDefault.decode(u8(tc.bytes)), BOM_STRING, "bom-plain:" + tc.encoding);
    s.eq(dDefault.decode(u8([...tc.bom, ...tc.bytes])), BOM_STRING, "bom-stripped:" + tc.encoding);
    for (const other of BOM_CASES) {
      if (other.encoding !== tc.encoding) {
        s.neq(dDefault.decode(u8([...other.bom, ...tc.bytes])), BOM_STRING, "wrong-bom:" + tc.encoding + "/" + other.encoding);
      }
    }
    const abc = u8(tc.abcBytes);
    s.eq(dTrue.decode(abc), "\uFEFFabc", "ignoreBOM=true 1:" + tc.encoding);
    s.eq(dTrue.decode(abc), "\uFEFFabc", "ignoreBOM=true 2:" + tc.encoding);
    s.eq(dFalse.decode(abc), "abc", "ignoreBOM=false 1:" + tc.encoding);
    s.eq(dFalse.decode(abc), "abc", "ignoreBOM=false 2:" + tc.encoding);
    s.eq(dDefault.decode(abc), "abc", "ignoreBOM-default 1:" + tc.encoding);
    s.eq(dDefault.decode(abc), "abc", "ignoreBOM-default 2:" + tc.encoding);
  }

  // BOM splitting / repeats (textdecoder-mistakes.any.js)
  {
    const d = new TextDecoder();
    s.eq(d.decode(u8([0x01, 0x02]), { stream: true }), "\x01\x02", "bom-split8-1");
    s.eq(d.decode(u8([0x03])), "\x03", "bom-split8-2");
    s.eq(d.decode(u8([0xef, 0xbb]), { stream: true }), "", "bom-split8-3");
    s.eq(d.decode(u8([0xbf]), { stream: true }), "", "bom-split8-4");
    s.eq(d.decode(u8([0xef, 0xbb]), { stream: true }), "", "bom-split8-5");
    s.eq(d.decode(u8([0xbf]), { stream: true }), "\uFEFF", "bom-split8-6");
    s.eq(d.decode(u8([0x42])), "B", "bom-split8-7");
    s.eq(d.decode(u8([]), { stream: true }), "", "bom-split8-empty");
    s.eq(d.decode(u8([0xef, 0xbb]), { stream: true }), "", "bom-split8-8");
    s.eq(d.decode(u8([0xbf, 0x43])), "C", "bom-split8-9");
    s.eq(d.decode(u8([0xef]), { stream: true }), "", "bom-split8-10");
    s.eq(d.decode(u8([0xbb, 0xbf, 42, 43])), "*+", "bom-split8-11");
  }
  {
    const d = new TextDecoder("utf-16le");
    s.eq(d.decode(u8([0xff, 0xfe]), { stream: true }), "", "bom-split16le-1");
    s.eq(d.decode(u8([0x03, 0x00])), "\x03", "bom-split16le-2");
    s.eq(d.decode(u8([0xff]), { stream: true }), "", "bom-split16le-3");
    s.eq(d.decode(u8([0xfe, 0x03, 0x00])), "\x03", "bom-split16le-4");
    s.eq(d.decode(u8([0xff, 0xfe]), { stream: true }), "", "bom-split16le-5");
    s.eq(d.decode(u8([0xff, 0xfe, 0x03, 0x00])), "\uFEFF\x03", "bom-split16le-6");
    s.eq(d.decode(u8([0xff]), { stream: true }), "", "bom-split16le-7");
    s.eq(d.decode(u8([0xfe, 0xff, 0xfe, 0x03, 0x00])), "\uFEFF\x03", "bom-split16le-8");
  }
  {
    const d = new TextDecoder("utf-16be");
    s.eq(d.decode(u8([0xfe, 0xff]), { stream: true }), "", "bom-split16be-1");
    s.eq(d.decode(u8([0x00, 0x03])), "\x03", "bom-split16be-2");
    s.eq(d.decode(u8([0xfe]), { stream: true }), "", "bom-split16be-3");
    s.eq(d.decode(u8([0xff, 0x00, 0x03])), "\x03", "bom-split16be-4");
    s.eq(d.decode(u8([0xfe, 0xff]), { stream: true }), "", "bom-split16be-5");
    s.eq(d.decode(u8([0xfe, 0xff, 0x00, 0x03])), "\uFEFF\x03", "bom-split16be-6");
    s.eq(d.decode(u8([0xfe]), { stream: true }), "", "bom-split16be-7");
    s.eq(d.decode(u8([0xff, 0xfe, 0xff, 0x00, 0x03])), "\uFEFF\x03", "bom-split16be-8");
  }

  // Fatal cases (textdecoder-fatal.any.js)
  for (const tc of FATAL_CASES) {
    s.throws("TypeError", () => { new TextDecoder(tc.encoding, { fatal: true }).decode(u8(tc.input)); }, "fatal:" + tc.encoding + ":" + tc.name);
  }

  // Fatal recovery & sticky fatal BOM (non-streaming)
  {
    const bytes = u8([226, 153, 165]);
    const d = new TextDecoder("utf-8", { fatal: true });
    s.eq(d.decode(new DataView(bytes.buffer, 0, 3)), "\u2665", "fatal-recover-1");
    s.throws("TypeError", () => { d.decode(new DataView(bytes.buffer, 0, 2)); }, "fatal-recover-2");
    s.eq(d.decode(new DataView(bytes.buffer, 0, 3)), "\u2665", "fatal-recover-3");
  }
  for (const tc of BOM_CASES) {
    const d = new TextDecoder(tc.encoding, { fatal: true });
    const at = tc.encoding === "utf-8" ? [0x40] : tc.encoding === "utf-16le" ? [0x40, 0x00] : [0x00, 0x40];
    s.throws("TypeError", () => { d.decode(u8([0xff])); }, "sticky-fatal-bom-1:" + tc.encoding);
    s.eq(d.decode(u8(tc.bom)), "", "sticky-fatal-bom-2:" + tc.encoding);
    s.throws("TypeError", () => { d.decode(u8([0xff])); }, "sticky-fatal-bom-3:" + tc.encoding);
    s.eq(d.decode(u8([...tc.bom, ...at])), "@", "sticky-fatal-bom-4:" + tc.encoding);
    s.throws("TypeError", () => { d.decode(u8([0xff])); }, "sticky-fatal-bom-5:" + tc.encoding);
    s.eq(d.decode(u8([...tc.bom, ...tc.bom])), "\uFEFF", "sticky-fatal-bom-6:" + tc.encoding);
  }

  // Fatal streaming (textdecoder-fatal-streaming.any.js)
  {
    const d = new TextDecoder("utf-16le", { fatal: true });
    const odd = u8([0x00]);
    const even = u8([0x00, 0x00]);
    s.eq(d.decode(odd, { stream: true }), "", "fatal-stream-16le-1");
    s.eq(d.decode(odd), "\u0000", "fatal-stream-16le-2");
    s.throws("TypeError", () => { d.decode(even, { stream: true }); d.decode(odd); }, "fatal-stream-16le-3");
    s.throws("TypeError", () => { d.decode(odd, { stream: true }); d.decode(even); }, "fatal-stream-16le-4");
    s.eq(d.decode(even, { stream: true }), "\u0000", "fatal-stream-16le-5");
    s.eq(d.decode(even), "\u0000", "fatal-stream-16le-6");
  }
  for (const tc of [
    { encoding: "utf-8", invalid: [0xff], a: [0x41] },
    { encoding: "utf-16le", invalid: [0x00, 0xdc], a: [0x41, 0x00] },
    { encoding: "utf-16be", invalid: [0xdc, 0x00], a: [0x00, 0x41] },
  ]) {
    const d = new TextDecoder(tc.encoding, { fatal: true });
    s.throws("TypeError", () => { d.decode(u8([...tc.invalid, ...tc.a]), { stream: true }); }, "fatal-discard-1:" + tc.encoding);
    s.eq(d.decode(u8(tc.a)), "A", "fatal-discard-2:" + tc.encoding);
  }
  for (const enc of ["utf-16le", "utf-16be"]) {
    const d = new TextDecoder(enc, { fatal: true });
    s.eq(d.decode(u8([0x00]), { stream: true }), "", "fatal-eof-1:" + enc);
    s.throws("TypeError", () => { d.decode(); }, "fatal-eof-2:" + enc);
    s.eq(d.decode(), "", "fatal-eof-3:" + enc);
  }
  {
    const d = new TextDecoder("utf-8", { fatal: true });
    s.throws("TypeError", () => { d.decode(u8([0xc0]), { stream: true }); }, "fatal-stream-utf8-1");
    s.throws("TypeError", () => { d.decode(u8([0xff]), { stream: true }); }, "fatal-stream-utf8-2");
    s.eq(d.decode(), "", "fatal-stream-utf8-3");
    s.throws("TypeError", () => { d.decode(u8([0xfd, 0xef]), { stream: true }); }, "fatal-stream-utf8-4");
    s.eq(d.decode(), "", "fatal-stream-utf8-5");
  }

  // UTF-16 surrogates (textdecoder-utf16-surrogates.any.js)
  for (const tc of UTF16_SURROGATE_CASES) {
    s.eq(new TextDecoder(tc.encoding).decode(u8(tc.input)), tc.expected, "utf16-surr:" + tc.name);
    s.throws("TypeError", () => { new TextDecoder(tc.encoding, { fatal: true }).decode(u8(tc.input)); }, "utf16-surr-fatal:" + tc.name);
  }

  // Streaming windows 1..5 on ArrayBuffer & SharedArrayBuffer (textdecoder-streaming.any.js)
  for (const shared of [false, true]) {
    for (const item of STREAMING_OCTETS) {
      for (let len = 1; len <= 5; len++) {
        let out = "";
        const d = new TextDecoder(item.encoding);
        for (let i = 0; i < item.bytes.length; i += len) {
          const chunk = item.bytes.slice(i, i + len);
          out += d.decode(makeBuf(shared, chunk), { stream: true });
        }
        out += d.decode();
        s.eq(out, STREAMING_STRING, "stream-win:" + item.encoding + ":" + len + ":" + shared);
      }
    }
    // UTF-8 streaming chunk error tests
    const d = new TextDecoder();
    s.eq(d.decode(makeBuf(shared, [0xc1]), { stream: true }), "\uFFFD", "s-c1:" + shared);
    s.eq(d.decode(), "", "s-c1-eof:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xf5]), { stream: true }), "\uFFFD", "s-f5:" + shared);
    s.eq(d.decode(), "", "s-f5-eof:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xe0, 0x41]), { stream: true }), "\uFFFDA", "s-e041:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x42])), "B", "s-e041-b:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xe0, 0x80]), { stream: true }), "\uFFFD\uFFFD", "s-e080:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x80])), "\uFFFD", "s-e080-2:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xed, 0xa0]), { stream: true }), "\uFFFD\uFFFD", "s-eda0:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x80])), "\uFFFD", "s-eda0-2:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xf0, 0x41]), { stream: true }), "\uFFFDA", "s-f041:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x42]), { stream: true }), "B", "s-f041-b:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x43])), "C", "s-f041-c:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xf0, 0x80]), { stream: true }), "\uFFFD\uFFFD", "s-f080:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x80]), { stream: true }), "\uFFFD", "s-f080-2:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x80])), "\uFFFD", "s-f080-3:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xf4, 0xa0]), { stream: true }), "\uFFFD\uFFFD", "s-f4a0:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x80]), { stream: true }), "\uFFFD", "s-f4a0-2:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x80])), "\uFFFD", "s-f4a0-3:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xf0, 0x90, 0x41]), { stream: true }), "\uFFFDA", "s-f09041:" + shared);
    s.eq(d.decode(makeBuf(shared, [0x42])), "B", "s-f09041-b:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xf0, 0x9f, 0x92]), { stream: true }), "", "s-4byte-1:" + shared);
    s.eq(d.decode(makeBuf(shared, [0xa9])), "\u{1F4A9}", "s-4byte-2:" + shared);

    // textdecoder-copy.any.js (utf-8, utf-16le, utf-16be, gbk on AB and SAB)
    const v1 = makeBuf(shared, [0xef, 0xbb]);
    const v2 = makeBuf(shared, [0xbf, 0x40]);
    const cd = new TextDecoder("utf-8");
    s.eq(cd.decode(v1.buffer, { stream: true }), "", "copy-utf8-1:" + shared);
    v1[0] = 1;
    v1[1] = 2;
    s.eq(cd.decode(v2.buffer), "@", "copy-utf8-2:" + shared);

    const g1 = makeBuf(shared, [0xc4]);
    const g2 = makeBuf(shared, [0xe3]);
    const gd = new TextDecoder("gbk");
    s.eq(gd.decode(g1, { stream: true }), "", "copy-gbk-1:" + shared);
    g1[0] = 0x41;
    s.eq(gd.decode(g2), "\u4f60", "copy-gbk-2:" + shared);

    const u16 = makeBuf(shared, [0x3d, 0xd8]);
    const u16b = makeBuf(shared, [0x00, 0xde]);
    const u16d = new TextDecoder("utf-16le");
    s.eq(u16d.decode(u16, { stream: true }), "", "copy-16le-1:" + shared);
    u16[0] = 0x41;
    u16[1] = 0x00;
    s.eq(u16d.decode(u16b), "\u{1f600}", "copy-16le-2:" + shared);
  }

  // EOF & replacement vectors (textdecoder-eof.any.js & mistakes)
  for (let i = 0; i < UTF8_EOF_VECTORS.length; i++) {
    const tc = UTF8_EOF_VECTORS[i]!;
    s.eq(new TextDecoder(tc.encoding).decode(u8(tc.bytes)), tc.expected, "eof:" + tc.encoding + ":" + i);
  }
  {
    const d = new TextDecoder();
    s.eq(d.decode(u8([0xf0]), { stream: true }), "", "eof-s-1");
    s.eq(d.decode(), "\uFFFD", "eof-s-2");
    s.eq(d.decode(u8([0xf0]), { stream: true }), "", "eof-s-3");
    s.eq(d.decode(u8([0x9f]), { stream: true }), "", "eof-s-4");
    s.eq(d.decode(), "\uFFFD", "eof-s-5");
    s.eq(d.decode(u8([0xf0, 0x9f]), { stream: true }), "", "eof-s-6");
    s.eq(d.decode(u8([0x92])), "\uFFFD", "eof-s-7");
    s.eq(d.decode(u8([0xf0, 0x9f]), { stream: true }), "", "eof-s-8");
    s.eq(d.decode(u8([0x41]), { stream: true }), "\uFFFDA", "eof-s-9");
    s.eq(d.decode(), "", "eof-s-10");
    s.eq(d.decode(u8([0xf0, 0x41, 0xf0]), { stream: true }), "\uFFFDA", "eof-s-11");
    s.eq(d.decode(), "\uFFFD", "eof-s-12");
    s.eq(d.decode(u8([0xf0]), { stream: true }), "", "eof-s-13");
    s.eq(d.decode(u8([0x8f]), { stream: true }), "\uFFFD\uFFFD", "eof-s-14");
    s.eq(d.decode(u8([0x92]), { stream: true }), "\uFFFD", "eof-s-15");
    s.eq(d.decode(), "", "eof-s-16");
    s.eq(d.decode(u8([0xf0]), { stream: true }), "", "eof-s-17");
    s.eq(d.decode(u8([0xc2]), { stream: true }), "\uFFFD", "eof-s-18");
    s.eq(d.decode(u8([0x80, 0x2a]), { stream: true }), "\x80*", "eof-s-19");
    s.eq(d.decode(), "", "eof-s-20");
  }

  // Optional arguments (textdecoder-arguments.any.js)
  {
    const d = new TextDecoder();
    s.eq(d.decode(undefined), "", "args-undef-1");
    d.decode(u8([0xc9]), { stream: true });
    s.eq(d.decode(undefined), "\uFFFD", "args-undef-2");
    s.eq(d.decode(undefined, undefined), "", "args-uu-1");
    d.decode(u8([0xc9]), { stream: true });
    s.eq(d.decode(undefined, undefined), "\uFFFD", "args-uu-2");
    s.eq(d.decode(undefined, {}), "", "args-uo-1");
    d.decode(u8([0xc9]), { stream: true });
    s.eq(d.decode(undefined, {}), "\uFFFD", "args-uo-2");
  }

  // Detached BufferSource inputs (ArrayBuffer, offset Uint8Array, offset DataView) & detach during options.stream
  for (const enc of ["utf-8", "utf-16le", "gbk"]) {
    const d = new TextDecoder(enc);
    const ab1 = new ArrayBuffer(4);
    detachBuffer(ab1);
    s.eq(d.decode(ab1), "", "detached-ab:" + enc);

    const ab2 = new ArrayBuffer(8);
    const u8v = new Uint8Array(ab2, 2, 4);
    detachBuffer(ab2);
    s.eq(d.decode(u8v), "", "detached-u8:" + enc);

    const ab3 = new ArrayBuffer(8);
    const dv = new DataView(ab3, 2, 4);
    detachBuffer(ab3);
    s.eq(d.decode(dv), "", "detached-dv:" + enc);

    const ab4 = new ArrayBuffer(8);
    const arr = new Uint8Array(ab4);
    arr.fill(0x41);
    const opts = {
      get stream(): boolean {
        detachBuffer(ab4);
        return false;
      },
    };
    s.eq(d.decode(arr, opts), "", "detach-in-opts:" + enc);
  }
  s.report();
}

// 4. All 28 single-byte encodings (all 256 bytes, replacement & fatal) + x-user-defined
function runSingleByte(): void {
  const s = new Section("single-byte");
  const all256 = new Uint8Array(256);
  for (let i = 0; i < 256; i++) all256[i] = i;

  // Non-fatal full 0x00..0xFF table check for every single-byte encoding + iso-8859-8-i
  for (const entry of SINGLE_BYTE_INDEXES) {
    const names = entry.encoding === "ISO-8859-8" ? ["ISO-8859-8", "ISO-8859-8-I"] : [entry.encoding];
    for (const encName of names) {
      const decoded = new TextDecoder(encName).decode(all256);
      s.eq(decoded.length, 256, "sb-len:" + encName);
      let ok = true;
      for (let i = 0; i < 256; i++) {
        const want = i < 0x80 ? i : (entry.table[i - 0x80] === null ? 0xfffd : entry.table[i - 0x80]!);
        if (decoded.charCodeAt(i) !== want) {
          ok = false;
          console.log("FAIL [single-byte] " + encName + ":" + i + " got=" + decoded.charCodeAt(i) + " want=" + want);
          break;
        }
      }
      s.eq(ok, true, "sb-map:" + encName);
    }
  }

  // x-user-defined (0x00..0x7F -> identity, 0x80..0xFF -> 0xF780..0xF7FF; never fatal)
  for (const fatal of [false, true]) {
    const decoded = new TextDecoder("x-user-defined", { fatal }).decode(all256);
    let ok = decoded.length === 256;
    for (let i = 0; ok && i < 256; i++) {
      const want = i < 0x80 ? i : 0xf700 + i;
      if (decoded.charCodeAt(i) !== want) ok = false;
    }
    s.eq(ok, true, "x-user-defined:fatal=" + fatal);
  }

  // textdecoder-fatal-single-byte.any.js: all 28 encodings × 256 bytes = 7,168 checks
  for (const spec of SINGLE_BYTE_FATAL) {
    const badSet = new Set<number>(spec.bad);
    const d = new TextDecoder(spec.encoding, { fatal: true });
    let okCount = 0;
    for (let b = 0; b < 256; b++) {
      const one = u8([b]);
      if (badSet.has(b)) {
        try {
          d.decode(one);
          s.fail++;
          console.log("FAIL [single-byte] fatal expected throw " + spec.encoding + ":" + b);
        } catch (e) {
          if (e instanceof TypeError) okCount++;
          else s.fail++;
        }
      } else {
        try {
          const out = d.decode(one);
          if (out.length === 1) okCount++;
          else s.fail++;
        } catch (_e) {
          s.fail++;
          console.log("FAIL [single-byte] fatal unexpected throw " + spec.encoding + ":" + b);
        }
      }
    }
    s.pass += okCount;
  }
  s.report();
}

// 5. Legacy multi-byte encodings (gb18030, gbk, big5, euc-jp, iso-2022-jp, shift_jis, euc-kr)
function runLegacyMultiByte(): void {
  const s = new Section("legacy-mb");

  // GB18030 explicit vectors (72 × 2 encodings = 144)
  for (const enc of ["gb18030", "gbk"]) {
    const d = new TextDecoder(enc);
    for (const v of GB18030_EXPLICIT) {
      s.eq(d.decode(u8(v.bytes)), v.expected, enc + ":" + v.name);
    }
    // GB18030 4-byte ranges (203 × 2 = 406)
    for (let i = 0; i < GB18030_RANGES.length; i++) {
      const [ptr, want] = GB18030_RANGES[i]!;
      const b0 = Math.floor(ptr / 12600) + 0x81;
      const b1 = Math.floor((ptr % 12600) / 1260) + 0x30;
      const b2 = Math.floor((ptr % 1260) / 10) + 0x81;
      const b3 = (ptr % 10) + 0x30;
      s.eq(d.decode(u8([b0, b1, b2, b3])), want, enc + ":range:" + i);
    }
  }

  // GBK pointers (82 vectors)
  for (let i = 0; i < GBK_POINTERS.length; i++) {
    const [ptr, cp] = GBK_POINTERS[i]!;
    const lead = Math.floor(ptr / 190) + 0x81;
    const trailOff = ptr % 190;
    const trail = trailOff + (trailOff < 0x3f ? 0x40 : 0x41);
    const want = String.fromCodePoint(cp);
    s.eq(new TextDecoder("gbk").decode(u8([lead, trail])), want, "gbk-ptr:" + ptr);
    s.eq(new TextDecoder("gb18030").decode(u8([lead, trail])), want, "gb18030-ptr:" + ptr);
  }

  // ISO-2022-JP vectors (excluding the 3 Node ICU quirks, which are tested in wpt-encoding.test.mjs)
  for (const v of ISO_2022_JP_VECTORS) {
    if (NODE_ICU_ISO2022JP_QUIRKS.includes(v.name)) continue;
    const buf = new ArrayBuffer(v.bytes.length);
    const view = new Int8Array(buf);
    for (let i = 0; i < v.bytes.length; i++) view[i] = v.bytes[i]!;
    s.eq(new TextDecoder("iso-2022-jp").decode(view), v.expected, "iso2022jp:" + v.name);
  }
  for (const fatal of [false, true]) {
    const d1 = new TextDecoder("iso-2022-jp", { fatal });
    s.eq(d1.decode(u8([0x1b, 0x28]), { stream: true }), "", "iso-reset-1:" + fatal);
    s.eq(d1.decode(u8([0x49, 0x21])), "\uFF61", "iso-reset-2:" + fatal);
    s.eq(d1.decode(u8([0x21])), "!", "iso-reset-3:" + fatal);
    const d2 = new TextDecoder("iso-2022-jp", { fatal });
    s.eq(d2.decode(u8([0x1b, 0x28, 0x49]), { stream: true }), "", "iso-flush-1:" + fatal);
    s.eq(d2.decode(), "", "iso-flush-2:" + fatal);
    s.eq(d2.decode(u8([0x21])), "!", "iso-flush-3:" + fatal);
  }

  // Legacy multi-byte error vectors (euc-jp, shift_jis, euc-kr, big5, iso-2022-jp)
  for (const v of LEGACY_MB_ERROR_VECTORS) {
    if (v.nodeIcuQuirk) continue;
    s.eq(new TextDecoder(v.encoding).decode(u8(v.bytes)), v.expected, "mb-err:" + v.name);
    s.throws("TypeError", () => { new TextDecoder(v.encoding, { fatal: true }).decode(u8(v.bytes)); }, "mb-err-fatal:" + v.name);
  }

  // Valid multi-byte streaming across EVERY split point, including empty chunk inserted at split (encoding_rs #126)
  for (const v of LEGACY_MB_VALID_STREAM_VECTORS) {
    if (v.nodeIcuQuirk) continue;
    const raw = u8(v.bytes);
    s.eq(new TextDecoder(v.encoding).decode(raw), v.expected, "mb-whole:" + v.name);
    s.eq(new TextDecoder(v.encoding, { fatal: true }).decode(raw), v.expected, "mb-whole-fatal:" + v.name);
    // 1-byte chunks
    {
      const d = new TextDecoder(v.encoding, { fatal: true });
      let acc = "";
      for (let i = 0; i < raw.length; i++) acc += d.decode(raw.subarray(i, i + 1), { stream: true });
      acc += d.decode();
      s.eq(acc, v.expected, "mb-1byte:" + v.name);
    }
    // Split at every boundary with an empty chunk in between
    for (let cut = 1; cut < raw.length; cut++) {
      const d = new TextDecoder(v.encoding);
      const out = d.decode(raw.subarray(0, cut), { stream: true })
        + d.decode(new Uint8Array(0), { stream: true })
        + d.decode(raw.subarray(cut), { stream: true })
        + d.decode();
      s.eq(out, v.expected, "mb-empty-split:" + v.name + "@" + cut);
    }
  }

  // Sticky multibyte state for EUC-JP (both replacement and fatal)
  for (const fatal of [false, true]) {
    const d = new TextDecoder("euc-jp", { fatal });
    s.eq(d.decode(u8([0xa1, 0xa1])), "\u3000", "sticky-eucjp-1:" + fatal);
    if (fatal) {
      s.throws("TypeError", () => { d.decode(u8([0x8f, 0xa1])); }, "sticky-eucjp-2:true");
    } else {
      s.eq(d.decode(u8([0x8f, 0xa1])), "\uFFFD", "sticky-eucjp-2:false");
    }
    s.eq(d.decode(u8([0xa1, 0xa1])), "\u3000", "sticky-eucjp-3:" + fatal);
  }
  s.report();
}

// 6. TextDecoderStream & TextEncoderStream (WPT encoding/streams/)
async function runStreams(): Promise<void> {
  const s = new Section("streams");

  // decode-attributes.any.js
  for (const [label, canonical] of [
    ["unicode-1-1-utf-8", "utf-8"],
    ["iso-8859-2", "iso-8859-2"],
    ["ascii", "windows-1252"],
    ["utf-16", "utf-16le"],
  ] as const) {
    s.eq(new TextDecoderStream(label).encoding, canonical, "attr-enc:" + label);
  }
  s.eq(new TextDecoderStream().encoding, "utf-8", "attr-default-enc");
  s.eq(new TextDecoderStream().fatal, false, "attr-default-fatal");
  s.eq(new TextDecoderStream().ignoreBOM, false, "attr-default-bom");
  s.eq(new TextDecoderStream("utf-8", { fatal: false, ignoreBOM: false }).fatal, false, "attr-fatal-f");
  s.eq(new TextDecoderStream("utf-8", { fatal: false, ignoreBOM: false }).ignoreBOM, false, "attr-bom-f");
  s.eq(new TextDecoderStream("utf-8", { fatal: true, ignoreBOM: true }).fatal, true, "attr-fatal-t");
  s.eq(new TextDecoderStream("utf-8", { fatal: true, ignoreBOM: true }).ignoreBOM, true, "attr-bom-t");
  s.throws("RangeError", () => { new TextDecoderStream(""); }, "attr-empty-label");
  s.throws("Error", () => { new TextDecoderStream("utf-8", { get fatal(): boolean { throw new Error("boom"); } }); }, "attr-throw-fatal");
  s.throws("Error", () => { new TextDecoderStream("utf-8", { get ignoreBOM(): boolean { throw new Error("boom"); } }); }, "attr-throw-bom");

  // decode-ignore-bom.any.js (all split points 0..3 for utf-8, utf-16le, utf-16be)
  for (const tc of BOM_CASES) {
    for (let split = 0; split < 4; split++) {
      for (const ignoreBOM of [true, false]) {
        const chunks = [u8(tc.abcBytes.slice(0, split)), u8(tc.abcBytes.slice(split))];
        const out = await streamToArray(streamFrom(chunks).pipeThrough(new TextDecoderStream(tc.encoding, { ignoreBOM })));
        s.eq(out.join(""), (ignoreBOM ? "\uFEFF" : "") + "abc", "stream-bom:" + tc.encoding + ":" + split + ":" + ignoreBOM);
      }
    }
  }

  // decode-incomplete-input.any.js
  {
    const out = await streamToArray(streamFrom([u8([229])]).pipeThrough(new TextDecoderStream()));
    s.eq(out.length, 1, "incomplete-len");
    s.eq(out[0], "\uFFFD", "incomplete-val");
    const outFatal = streamFrom([u8([229])]).pipeThrough(new TextDecoderStream("utf-8", { fatal: true }));
    await s.rejects("TypeError", outFatal.getReader().read(), "incomplete-fatal");
  }

  // decode-non-utf8.any.js + legacy encodings
  for (const tc of STREAM_NON_UTF8_CASES) {
    {
      const stream = new TextDecoderStream(tc.name);
      const reader = stream.readable.getReader();
      const writer = stream.writable.getWriter();
      const wp = writer.write(u8(tc.value));
      const { value, done } = await reader.read();
      s.eq(done, false, "nonutf8-done:" + tc.name);
      s.eq(value, tc.expected, "nonutf8-val:" + tc.name);
      await wp;
      await writer.close();
    }
    if (tc.invalid !== undefined) {
      {
        const stream = new TextDecoderStream(tc.name);
        const reader = stream.readable.getReader();
        const writer = stream.writable.getWriter();
        const wp = writer.write(u8(tc.invalid));
        const cp = writer.close();
        const { value, done } = await reader.read();
        s.eq(done, false, "nonutf8-inv-done:" + tc.name);
        s.eq(value, "\uFFFD", "nonutf8-inv-val:" + tc.name);
        await Promise.all([wp, cp]);
      }
      {
        const stream = new TextDecoderStream(tc.name, { fatal: true });
        const reader = stream.readable.getReader();
        const writer = stream.writable.getWriter();
        const wp = writer.write(u8(tc.invalid));
        const cp = writer.close();
        await s.rejects("TypeError", reader.read(), "nonutf8-fatal-r:" + tc.name);
        await s.rejects("TypeError", Promise.all([wp, cp]), "nonutf8-fatal-w:" + tc.name);
      }
    }
  }

  // decode-split-character.any.js
  for (let split = 1; split < 7; split++) {
    const out1 = await streamToArray(
      streamFrom([u8(STREAM_UTF8_INPUT.slice(0, split)), u8(STREAM_UTF8_INPUT.slice(split))]).pipeThrough(new TextDecoderStream())
    );
    s.eq(out1.length, 2, "split-len:" + split);
    s.eq(out1.join(""), STREAM_UTF8_EXPECTED, "split-val:" + split);
    const out2 = await streamToArray(
      streamFrom([u8(STREAM_UTF8_INPUT.slice(0, split)), u8([]), u8(STREAM_UTF8_INPUT.slice(split))]).pipeThrough(new TextDecoderStream())
    );
    s.eq(out2.length, 2, "split-empty-len:" + split);
    s.eq(out2.join(""), STREAM_UTF8_EXPECTED, "split-empty-val:" + split);
  }
  {
    const out = await streamToArray(
      streamFrom([u8(STREAM_UTF8_INPUT.slice(0, 6)), u8(STREAM_UTF8_INPUT.slice(6))]).pipeThrough(new TextDecoderStream())
    );
    s.eq(out[0], "I \u{1F499}", "split-immediate-0");
    s.eq(out[1], " streams", "split-immediate-1");
  }

  // readable-writable-properties.any.js
  {
    const te = new TextEncoderStream();
    s.eq(te.encoding, "utf-8", "rw-te-enc");
    s.eq(te.readable instanceof ReadableStream, true, "rw-te-r");
    s.eq(te.writable instanceof WritableStream, true, "rw-te-w");
    const tr = te.readable.getReader();
    const tw = te.writable.getWriter();
    tr.releaseLock();
    tw.releaseLock();

    const td = new TextDecoderStream();
    s.eq(td.readable instanceof ReadableStream, true, "rw-td-r");
    s.eq(td.writable instanceof WritableStream, true, "rw-td-w");
    const dr = td.readable.getReader();
    const dw = td.writable.getWriter();
    dr.releaseLock();
    dw.releaseLock();
  }

  // decode-utf8.any.js (ArrayBuffer & SharedArrayBuffer + detached BufferSource chunks)
  for (const shared of [false, true]) {
    const empty = makeBuf(shared, []);
    const full = makeBuf(shared, STREAM_UTF8_INPUT);
    const r1 = await streamToArray(streamFrom([full]).pipeThrough(new TextDecoderStream()));
    s.eq(r1.length === 1 && r1[0] === STREAM_UTF8_EXPECTED, true, "utf8-one:" + shared);
    const r2 = await streamToArray(streamFrom([empty]).pipeThrough(new TextDecoderStream()));
    s.eq(r2.length, 0, "utf8-empty:" + shared);
    const r3 = await streamToArray(streamFrom([empty, full]).pipeThrough(new TextDecoderStream()));
    s.eq(r3.length === 1 && r3[0] === STREAM_UTF8_EXPECTED, true, "utf8-lead-empty:" + shared);
    const r4 = await streamToArray(streamFrom([full, empty]).pipeThrough(new TextDecoderStream()));
    s.eq(r4.length === 1 && r4[0] === STREAM_UTF8_EXPECTED, true, "utf8-trail-empty:" + shared);
    const eofChunk = makeBuf(shared, [0xf0, 0x9f, 0x92]);
    const r5 = await streamToArray(streamFrom([eofChunk]).pipeThrough(new TextDecoderStream()));
    s.eq(r5.length === 1 && r5[0] === "\uFFFD", true, "utf8-eof:" + shared);
  }
  {
    const ab1 = new ArrayBuffer(3);
    const v1 = new Uint8Array(ab1, 1, 1);
    v1[0] = 65;
    detachBuffer(ab1);
    const r1 = await streamToArray(streamFrom([v1]).pipeThrough(new TextDecoderStream()));
    s.eq(r1.length, 0, "stream-detached-u8");

    const ab2 = new ArrayBuffer(2);
    detachBuffer(ab2);
    const r2 = await streamToArray(streamFrom([ab2]).pipeThrough(new TextDecoderStream()));
    s.eq(r2.length, 0, "stream-detached-ab");
  }

  // TextDecoderStream split-chunk streaming across UTF-16LE/BE and all legacy multi-byte encodings
  for (const tc of [
    { enc: "utf-16le", bytes: [0x3d, 0xd8, 0x00, 0xde, 0x41, 0x00], expected: "\u{1f600}A" },
    { enc: "utf-16be", bytes: [0xd8, 0x3d, 0xde, 0x00, 0x00, 0x41], expected: "\u{1f600}A" },
    { enc: "gb18030", bytes: [0xc4, 0xe3, 0x94, 0x39, 0xfc, 0x36], expected: "\u4f60\u{1f600}" },
    { enc: "gbk", bytes: [0xc4, 0xe3, 0xba, 0xc3], expected: "\u4f60\u597d" },
    { enc: "big5", bytes: [0xa7, 0x41, 0xa6, 0x6e], expected: "\u4f60\u597d" },
    { enc: "shift_jis", bytes: [0x82, 0xb1, 0x82, 0xf1], expected: "\u3053\u3093" },
    { enc: "euc-jp", bytes: [0xa4, 0xb3, 0x8f, 0xb0, 0xa1], expected: "\u3053\u4e02" },
    { enc: "euc-kr", bytes: [0xbe, 0xc8, 0xb3, 0xe7], expected: "\uc548\ub155" },
    { enc: "iso-2022-jp", bytes: [0x1b, 0x24, 0x42, 0x24, 0x33, 0x1b, 0x28, 0x42, 0x41], expected: "\u3053A" },
  ]) {
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < tc.bytes.length; i++) chunks.push(u8([tc.bytes[i]!]));
    const out = await streamToArray(streamFrom(chunks).pipeThrough(new TextDecoderStream(tc.enc, { fatal: true })));
    s.eq(out.join(""), tc.expected, "stream-1byte:" + tc.enc);
  }

  // encode-utf8.any.js
  for (const tc of STREAM_ENCODE_UTF8_CASES) {
    const out = await streamToArray(streamFrom(tc.input).pipeThrough(new TextEncoderStream()));
    s.eq(out.length, tc.output.length, "enc-stream-len:" + tc.description);
    for (let i = 0; i < Math.min(out.length, tc.output.length); i++) {
      s.bytesEq(out[i]!, tc.output[i]!, "enc-stream-chunk:" + tc.description + "#" + i);
    }
  }
  s.report();
}

async function main(): Promise<void> {
  runLabels();
  runTextEncoder();
  runUtfDecoders();
  runSingleByte();
  runLegacyMultiByte();
  await runStreams();
  console.log("TOTAL: PASS=" + totalPass + " FAIL=" + totalFail);
}
main();
