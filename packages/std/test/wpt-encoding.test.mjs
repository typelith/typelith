// Strict WHATWG WPT Encoding Standard conformance tests for vectors where Node 26.12.1's ICU backend
// diverges from the WHATWG Encoding Standard, plus lith:encoding and stream getter checks.
import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

import { INVALID_NON_ASCII_LABELS } from "../../../tests/wpt/encoding/encodings.ts";
import { ISO_2022_JP_VECTORS } from "../../../tests/wpt/encoding/legacy-mb-tables.ts";
import { LEGACY_MB_ERROR_VECTORS, LEGACY_MB_VALID_STREAM_VECTORS } from "../../../tests/wpt/encoding/legacy-mb-extra.ts";

function buildAndRun(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "wpt-enc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.ts");
  const bin = join(dir, "main");
  writeFileSync(file, source);
  buildProgram([file, "-o", bin]);
  return runProgram(bin, [], { timeout: 15000 }).trimEnd();
}

it("lith passes strict WHATWG WPT vectors where Node 26.12.1 ICU diverges", t => {
  const hkscs = LEGACY_MB_VALID_STREAM_VECTORS.filter(v => v.nodeIcuQuirk);
  const out = buildAndRun(t, `
    const INVALID_NON_ASCII_LABELS: readonly string[] = ${JSON.stringify(INVALID_NON_ASCII_LABELS)};
    const ISO_2022_JP_VECTORS: readonly { bytes: number[]; expected: string; name: string }[] = ${JSON.stringify(ISO_2022_JP_VECTORS)};
    const LEGACY_MB_ERROR_VECTORS: readonly { encoding: string; bytes: number[]; expected: string; name: string; nodeIcuQuirk?: boolean }[] = ${JSON.stringify(LEGACY_MB_ERROR_VECTORS)};
    const HKSCS_VECTORS: readonly { encoding: string; bytes: number[]; expected: string; name: string; nodeIcuQuirk?: boolean }[] = ${JSON.stringify(hkscs)};

    let pass = 0;
    let fail = 0;
    function eq(a: unknown, b: unknown, name: string): void {
      if (a === b) pass++;
      else { fail++; console.log("FAIL " + name); }
    }
    function throwsRange(fn: () => void, name: string): void {
      try { fn(); fail++; console.log("FAIL no-throw " + name); }
      catch (e) { if (e instanceof RangeError) pass++; else { fail++; console.log("FAIL wrong-err " + name); } }
    }
    function throwsType(fn: () => void, name: string): void {
      try { fn(); fail++; console.log("FAIL no-throw " + name); }
      catch (e) { if (e instanceof TypeError) pass++; else { fail++; console.log("FAIL wrong-err " + name); } }
    }
    function u8(xs: readonly number[]): Uint8Array {
      const b = new Uint8Array(xs.length);
      for (let i = 0; i < xs.length; i++) b[i] = xs[i]!;
      return b;
    }

    // 1. Kelvin-sign non-ASCII labels (WPT textdecoder-mistakes.any.js)
    for (const label of INVALID_NON_ASCII_LABELS) {
      throwsRange(() => { new TextDecoder(label); }, "kelvin:" + label);
    }

    // 2. All 34 ISO-2022-JP vectors (including the 3 Node ICU divergences)
    for (const v of ISO_2022_JP_VECTORS) {
      eq(new TextDecoder("iso-2022-jp").decode(u8(v.bytes)), v.expected, "iso2022jp:" + v.name);
    }

    // 3. All 48 legacy multi-byte error vectors (including all Node ICU divergences)
    for (const v of LEGACY_MB_ERROR_VECTORS) {
      eq(new TextDecoder(v.encoding).decode(u8(v.bytes)), v.expected, "mb-err:" + v.name);
      throwsType(() => { new TextDecoder(v.encoding, { fatal: true }).decode(u8(v.bytes)); }, "mb-err-fatal:" + v.name);
    }

    // 4. Big5 HKSCS combining pairs & streaming splits (Node ICU maps to PUA)
    for (const v of HKSCS_VECTORS) {
      const raw = u8(v.bytes);
      eq(new TextDecoder(v.encoding).decode(raw), v.expected, "hkscs-whole");
      eq(new TextDecoder(v.encoding, { fatal: true }).decode(raw), v.expected, "hkscs-fatal");
      for (let cut = 1; cut < raw.length; cut++) {
        const d = new TextDecoder(v.encoding);
        const out = d.decode(raw.subarray(0, cut), { stream: true })
          + d.decode(new Uint8Array(0), { stream: true })
          + d.decode(raw.subarray(cut), { stream: true })
          + d.decode();
        eq(out, v.expected, "hkscs-split@" + cut);
      }
    }

    // 5. ISO-2022-JP fatal streaming reset (WPT textdecoder-mistakes.any.js)
    {
      const d1 = new TextDecoder("iso-2022-jp", { fatal: true });
      eq(d1.decode(u8([0x7e])), "~", "iso-fatal-1");
      throwsType(() => { d1.decode(u8([0x1b, 0x28, 0x4a, 0xff]), { stream: true }); }, "iso-fatal-2");
      eq(d1.decode(u8([0x7e])), "~", "iso-fatal-3");

      const d2 = new TextDecoder("iso-2022-jp", { fatal: true });
      eq(d2.decode(u8([0x42])), "B", "iso-fatal-4");
      throwsType(() => { d2.decode(u8([0x1b, 0x28, 0x49, 0xff]), { stream: true }); }, "iso-fatal-5");
      eq(d2.decode(u8([0x42])), "B", "iso-fatal-6");
    }

    // 6. UTF-16LE / UTF-16BE fatal streaming BOM reset (WPT textdecoder-fatal-streaming.any.js)
    for (const tc of [
      { enc: "utf-16le", bom: [0xff, 0xfe], inv: [0x00, 0xdc], a: [0x41, 0x00] },
      { enc: "utf-16be", bom: [0xfe, 0xff], inv: [0xdc, 0x00], a: [0x00, 0x41] },
    ]) {
      const d = new TextDecoder(tc.enc, { fatal: true });
      eq(d.decode(u8(tc.bom), { stream: true }), "", "bom-reset-1:" + tc.enc);
      throwsType(() => { d.decode(u8(tc.inv), { stream: true }); }, "bom-reset-2:" + tc.enc);
      eq(d.decode(u8([...tc.bom, ...tc.a])), "A", "bom-reset-3:" + tc.enc);
    }

    // 7. Big5 EOF streaming push-back (WPT textdecoder-eof.any.js)
    {
      const d = new TextDecoder("Big5");
      eq(d.decode(u8([0x81, 0x40]), { stream: true }), "\uFFFD@", "big5-eof-1");
      eq(d.decode(), "", "big5-eof-2");
      eq(d.decode(u8([0x81]), { stream: true }), "", "big5-eof-3");
      eq(d.decode(u8([0x40]), { stream: true }), "\uFFFD@", "big5-eof-4");
      eq(d.decode(), "", "big5-eof-5");
    }

    console.log("STRICT_WPT: PASS=" + pass + " FAIL=" + fail);
  `);
  assert.equal(out, "STRICT_WPT: PASS=155 FAIL=0");
});

it("lith:encoding CharsetDecoder/CharsetDecoderStream conformance", t => {
  const out = buildAndRun(t, `
    import { CharsetDecoder, CharsetEncoder, CharsetDecoderStream, CharsetEncoderStream, encode, decode, detectBom } from "lith:encoding";

    let pass = 0;
    let fail = 0;
    function eq(a: unknown, b: unknown, name: string): void {
      if (a === b) pass++;
      else { fail++; console.log("FAIL " + name); }
    }

    async function run(): Promise<void> {
      for (const [label, text] of [
        ["utf-8", "hello 你好 😀"],
        ["utf-16le", "hello 你好 😀"],
        ["utf-16be", "hello 你好 😀"],
        ["gb18030", "你好😀"],
        ["gbk", "你好世界"],
        ["big5", "你好世界"],
        ["shift_jis", "こんにちは世界"],
        ["euc-jp", "こんにちは世界"],
        ["euc-kr", "안녕하세요"],
        ["iso-2022-jp", "AこんにちはZ"],
        ["windows-1252", "caf\u00e9 \u20ac"],
      ] as const) {
        const bytes = encode(text, label);
        eq(decode(bytes, label, { fatal: true }), text, "oneshot:" + label);

        const rs = new ReadableStream<Uint8Array>({
          start(c) {
            for (let i = 0; i < bytes.length; i++) c.enqueue(bytes.subarray(i, i + 1));
            c.close();
          },
        });
        let got = "";
        for await (const chunk of rs.pipeThrough(new CharsetDecoderStream(label, { fatal: true }))) got += chunk;
        eq(got, text, "stream-dec:" + label);

        const src = new ReadableStream<string>({
          start(c) {
            for (let i = 0; i < text.length; i++) c.enqueue(text.slice(i, i + 1));
            c.close();
          },
        });
        let rt = "";
        for await (const chunk of src.pipeThrough(new CharsetEncoderStream(label)).pipeThrough(new CharsetDecoderStream(label, { fatal: true }))) {
          rt += chunk;
        }
        eq(rt, text, "stream-rt:" + label);
      }

      eq(detectBom(new Uint8Array([0xef, 0xbb, 0xbf])), "utf-8", "bom-8");
      eq(detectBom(new Uint8Array([0xfe, 0xff])), "utf-16be", "bom-16be");
      eq(detectBom(new Uint8Array([0xff, 0xfe])), "utf-16le", "bom-16le");
      eq(detectBom(new Uint8Array([0x41, 0x42])), undefined, "bom-none");

      for (const bad of ["replacement", "hz-gb-2312", "utf-7", ""]) {
        let threwD = false;
        try { new CharsetDecoder(bad); } catch (e) { threwD = e instanceof RangeError; }
        eq(threwD, true, "cd-bad:" + bad);
        let threwE = false;
        try { new CharsetEncoder(bad); } catch (e) { threwE = e instanceof RangeError; }
        eq(threwE, true, "ce-bad:" + bad);
      }

      console.log("STD2_ENC: PASS=" + pass + " FAIL=" + fail);
    }
    run();
  `);
  assert.equal(out, "STD2_ENC: PASS=45 FAIL=0");
});
